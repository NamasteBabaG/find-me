export function MapButton({ text, close }: { text: string; close: () => void }) {
  return (
    <button type="button" className="fm-btn fm-btn--kid fm-btn--secondary ap-to-map" onClick={close}>
      <span aria-hidden="true" className="fm-btn__arrow fm-btn__arrow--back" />
      {text}
    </button>
  );
}
