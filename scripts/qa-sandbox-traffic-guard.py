import json
import os
import stat
import subprocess
import sys
import time
from pathlib import Path


HARD_CAP = 12_000_000_000
DRAIN_AT = 9_000_000_000
INTERFACE = Path('/sys/class/net/eth0/statistics')
FIREWALL_LEASE = Path('/proc/net/xt_recent/QASEVEN')
STOP = Path('/dev/shm/qa-guard.off')
READY = Path('/dev/shm/qa-guard.ok')
METER = Path('/dev/shm/findme-qa-traffic-v1')
SAMPLE = METER / 'sample.json'


def usage():
    sent = int((INTERFACE / 'tx_bytes').read_text())
    received = int((INTERFACE / 'rx_bytes').read_text())
    return sent, sent + received


def publish(deadline, sent, total, draining):
    now = int(time.time())
    payload = {'version': 1, 'at': now, 'deadline': deadline, 'bytes': total,
               'drainAt': DRAIN_AT, 'cap': HARD_CAP, 'draining': draining}
    temporary = METER / 'sample.tmp'
    with temporary.open('x') as file:
        os.fchmod(file.fileno(), 0o644)
        json.dump(payload, file)
    os.replace(temporary, SAMPLE)
    # Retain the original supervisor's startup proof.
    identity = METER / 'ready.tmp'
    with identity.open('x') as file:
        file.write(f'{sent} {now} {deadline}')
    os.replace(identity, READY)


def firewall_rule(chain):
    return subprocess.check_output(['iptables', '-S', chain], text=True)


def guard(deadline):
    os.umask(0o077)
    budget_chain = firewall_rule('QA_BUDGET')
    if ('--rcheck --seconds 1 --name QASEVEN --mask 0.0.0.0 --rsource -j RETURN' not in budget_chain
            or '-j REJECT' not in budget_chain or '443,6543 -j QA_BUDGET' not in firewall_rule('OUTPUT')
            or not 0 < deadline - time.time() <= 6900 or STOP.exists()):
        raise RuntimeError('QA traffic guard startup refused')
    sent, total = usage()
    if sent >= 100_000_000 or total >= 2_400_000_000:
        raise RuntimeError('QA traffic guard bootstrap allowance exceeded')
    try:
        METER.mkdir(mode=0o700)
        METER.chmod(0o755)
    except FileExistsError:
        pass
    info = METER.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022:
        raise RuntimeError('QA traffic meter directory is not root-owned and protected')
    lock = METER / 'guard.lock'
    lock.touch(exist_ok=False)
    try:
        previous = total
        published = 0.0
        draining = False
        while time.time() < deadline and not STOP.exists():
            sent, total = usage()
            if total < previous or total >= HARD_CAP:
                break
            previous = total
            threshold_reached = total >= DRAIN_AT and not draining
            draining = draining or threshold_reached
            tick = time.monotonic()
            if threshold_reached or tick - published >= 1:
                publish(deadline, sent, total, draining)
                published = tick
            # Keep the firewall lease alive during the drain so the worker
            # can retain results and send notices until the hard cutoff.
            FIREWALL_LEASE.write_text('+0.0.0.0\n')
            time.sleep(.05)
    finally:
        try:
            FIREWALL_LEASE.write_text('/\n')
        finally:
            READY.unlink(missing_ok=True)
            SAMPLE.unlink(missing_ok=True)
            (METER / 'sample.tmp').unlink(missing_ok=True)
            (METER / 'ready.tmp').unlink(missing_ok=True)
            lock.unlink(missing_ok=True)


if __name__ == '__main__':
    guard(int(sys.argv[1]))
