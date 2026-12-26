import React, { useId, type ReactNode } from "react";
import { PlaceEmblem, timeSticker } from "./PlaceEmblem";

// Collectible travel stickers for the public carousel only. No board crops or discovery clues.
const ink = "var(--ink)";
const gold = "var(--sun)";
const cream = "#fff4cc";
const rose = "#ff537c";
const mint = "#45dfad";
const blue = "#40c6ff";
const purple = "#9361ec";

function Spark({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return <path transform={`translate(${x} ${y}) scale(${s})`} fill={gold} strokeWidth="2.6" d="M0-12Q2-2 10 0 2 2 0 12-2 2-10 0-2-2 0-12Z" />;
}

function Eyes({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return <g transform={`translate(${x} ${y}) scale(${s})`}>
    {[-8, 8].map(cx => <g key={cx}>
      <ellipse cx={cx} cy="0" rx="8.6" ry="11" fill="white" strokeWidth="3.3" />
      <circle cx={cx+2} cy="-1" r="4.8" fill={ink} stroke="none" />
      <circle cx={cx+3.4} cy="-3.1" r="1.6" fill="white" stroke="none" />
    </g>)}
  </g>;
}

function Cloud({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return <g transform={`translate(${x} ${y}) scale(${s})`}>
    <path fill="#cbecff" d="M-30 10C-40 9-38-9-23-7Q-16-22-3-14C6-25 24-17 23-6C39-9 41 9 31 10Z" />
    <path fill="white" stroke="none" d="M-30 4Q-38-5-22-5Q-15-20-2-11C6-23 22-15 21-4Q35-6 33 4Z"/>
  </g>;
}

function Palm({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return <g transform={`translate(${x} ${y}) scale(${s})`} strokeWidth="3.7">
    <path d="M-6 49Q5 26-1 0H5Q14 27 6 49Z" fill="#ef9566" />
    <path d="M1 0Q-20-18-30 11Q-18 2-7 6Q-21 8-15 26Q-6 10 2 6Q18 8 23 19Q26 4 13 1Q24-2 30 4Q25-15 6-7Q1-21-15-18Z" fill={mint} />
    <path d="M-6 2Q-14-1-19 3M7 0L17-5" stroke="white" strokeWidth="2.5" />
  </g>;
}

const water = <>
  <path d="M21 108Q31 99 46 105T77 105T108 105T146 105Q147 122 132 125Q85 134 36 124Q24 122 21 108Z" fill={blue}/>
  <path d="M35 113q7 5 16 1m16 6h22m20-7q10 4 18-1" stroke="white" strokeWidth="4"/>
</>;

const journey: Record<string, ReactNode> = {
  newyork: <>
    <circle cx="116" cy="54" r="27" fill={gold} />
    <path d="M21 108V71H40V49H58V99H99V70H111V50H116V39H123V50H129V79H145V110Z" fill="#627bd8"/>
    <path d="M29 79v6m0 8v3M48 57v4m0 9v4m0 8v4m71-26v6m0 9v6m18 6v6" stroke={cream} strokeWidth="4"/>
    <path fill={mint} d="M58 112L66 74L45 45L54 39L76 63H94L116 83L106 96L98 90L105 112Z"/>
    <path fill="#089d92" d="M61 110L82 80L78 107L92 91L99 109" strokeWidth="2.4"/>
    <path fill={cream} d="M100 73l15 7-11 21-15-7z"/>
    <path d="M63 50Q64 30 81 33Q103 32 102 50V58Q98 73 84 73T63 58Z" fill="#8ef5d3"/>
    <path d="M63 53L52 35L70 40L69 22L80 33L86 13L93 32L108 22L104 40L118 35L103 54Q86 41 63 53Z" fill={mint}/>
    <Eyes x={84} y={59} s={.78}/>
    <path d="M41 33Q28 25 43 12Q42 22 52 20Q60 30 49 35" fill="#ff812a"/>
    <path d="M35 32H57L53 43H40Z" fill={gold}/>
    <path d="M56 108H109L114 119H50Z" fill="#ffe4a2"/>
    {water}<Spark x={134} y={33} s={.73}/>
  </>,
  amazon: <>
    <path d="M55 113Q9 99 21 53Q54 61 55 94Q49 48 83 28Q93 57 79 91Q103 52 144 67Q146 108 110 118Z" fill="#21bc83"/>
    <path d="M32 72L52 105M124 81L90 109M132 94L111 93" stroke="#b5fa78" strokeWidth="5"/>
    <path d="M23 121L126 100Q139 99 135 110L36 133Q23 134 23 121Z" fill="#ac673e"/>
    <path d="M59 69Q25 43 50 26Q58 18 69 21L60 13Q78 11 82 23Q108 23 108 52Q108 78 94 104Q72 119 46 96L24 113Q15 116 22 100L42 75Z" fill="#29315f"/>
    <path d="M84 41C57 34 56 72 66 91Q74 108 90 103Q102 93 102 66Z" fill={cream}/>
    <path d="M39 90Q48 59 72 76Q65 105 39 90Z" fill="#5880ee"/>
    <path d="M86 32Q140 22 153 64Q155 76 147 80Q138 61 89 66Z" fill="#ff922d"/>
    <path d="M88 34Q123 27 139 47L92 52Z" fill={gold} stroke="none"/>
    <path d="M139 45Q155 60 150 76L137 64Z" fill={ink}/>
    <Eyes x={76} y={51} s={1.1}/>
    <path d="M63 109l2 8m9-10 2 8m10-10 2 7" stroke={gold} strokeWidth="5"/>
    <Spark x={31} y={34} s={.8}/>
  </>,
  paris: <>
    <path fill="#ffb4b5" d="M26 97C12 44 65 19 102 33Q151 41 134 103Z" stroke="none"/>
    <Cloud x={44} y={58} s={.65}/>
    <path d="M80 16V29M60 84L96 62M66 62L102 84M44 108H115" />
    <path d="M76 26H86Q91 77 124 119H103Q80 79 58 119H37Q69 79 76 26Z" fill={gold}/>
    <path d="M81 41Q84 81 112 114M67 64L95 85M94 64L65 85M73 56L89 56" strokeWidth="3"/>
    <path d="M64 56H98V64H64ZM50 84H110V93H50Z" fill="#ff8e4e"/>
    <path d="M25 123Q15 101 37 106Q48 91 59 112Q72 112 69 123ZM94 123Q91 108 107 110Q117 87 133 105Q150 105 144 123Z" fill={mint}/>
    <g transform="rotate(12 121 42)">
      <path d="M118 63L117 71M115 45Q110 60 120 63" strokeWidth="2"/>
      <path d="M121 58Q89 38 104 23Q114 15 122 27Q131 14 141 24Q154 39 121 58Z" fill={rose}/>
      <path d="M108 34Q107 29 112 28" stroke="white" strokeWidth="4"/>
    </g>
    <Spark x={43} y={37} s={.84}/>
  </>,
  marrakech: <>
    <circle cx="114" cy="54" r="32" fill="#ffbf45" stroke="none"/>
    <path d="M27 117V54H37V42H47V54H64V29H74V40H85V28H95V40H105V29H116V62H137V119Z" fill="#f68a59"/>
    <path d="M32 68H49M34 77H43M120 76H136M125 86H134" stroke="#bd4837"/>
    <path d="M48 121V79Q49 60 84 47Q119 60 120 79V121Z" fill={gold}/>
    <path d="M58 119V82Q58 67 84 57Q110 67 110 82V119Z" fill="#0d989b"/>
    <path d="M84 65V119M68 82V111M100 82V111" stroke={mint} strokeWidth="3"/>
    <circle cx="76" cy="92" r="4" fill={gold}/><circle cx="92" cy="92" r="4" fill={gold}/>
    <Palm x={36} y={52} s={.82}/>
    <path fill="#ffbd71" d="M16 126Q30 109 61 118T113 115Q140 111 147 126Z"/>
    <path fill={blue} d="M119 98H143L139 104Q152 118 139 125H122Q108 116 123 104Z"/>
    <path d="M118 112h25" stroke={cream}/>
    <Spark x={136} y={47}/>
  </>,
  giza: <>
    <circle cx="104" cy="61" r="43" fill="#ff8550" stroke="none"/>
    <path d="M25 67H64M32 56H53M110 42H142" stroke={cream} strokeWidth="5"/>
    <path d="M76 111L112 54L154 113Z" fill="#ffc243"/>
    <path d="M112 54L122 110H153Z" fill="#cb6347"/>
    <path d="M15 117L69 28L124 117Z" fill="#ffdb68"/>
    <path d="M69 28L83 112L123 117Z" fill="#f08441"/>
    <path d="M57 49H72L69 28Z" fill={cream} strokeWidth="2"/>
    <path d="M46 79h13m-8-9h7M31 99h14m18-6h10m21 7h5" stroke="#dc843d" strokeWidth="4"/>
    <path d="M19 119Q41 99 82 111Q117 119 148 107L142 124Q57 136 19 119Z" fill="#f7a348"/>
    <Palm x={127} y={80} s={.76}/>
    <Spark x={40} y={34} s={.9}/>
    <path d="M98 36q6-7 13 0 6-7 12 0" strokeWidth="2.8"/>
  </>,
  tokyo: <>
    <circle cx="103" cy="58" r="36" fill="#ff6667" stroke="none"/>
    <path fill="#6aa9ef" d="M20 114L84 37L148 115Z"/>
    <path d="M61 65L84 37L108 66L95 62L88 70L78 62L69 69Z" fill="white" strokeWidth="2.4"/>
    <path d="M52 43H65L58 118H42ZM106 43H118L126 119H112Z" fill="#ff5939"/>
    <path d="M33 66H136V75H33ZM29 32Q86 46 140 32L132 49Q87 56 37 49Z" fill="#ff5e40"/>
    <path d="M29 32Q88 46 140 32" strokeWidth="7"/>
    <path d="M80 52H91V67H80Z" fill={gold}/>
    <path d="M32 121Q27 102 54 109Q71 95 85 115Q98 96 117 106Q140 96 141 122Z" fill="#fb9cd7"/>
    <path d="M23 112Q39 92 29 68M32 92L53 80"/>
    {[[25,65],[44,80],[26,88],[126,105],[140,92]].map(([x,y],i)=><g key={i} transform={`translate(${x} ${y})`}><path d="M-4-7Q0-19 6-7Q19-6 10 4Q12 17 0 10Q-10 17-10 4Q-20-5-4-7Z" fill={i%2?rose:"#ffb4cb"} strokeWidth="2.5"/><circle r="3" fill={cream} stroke="none"/></g>)}
  </>,
  greatwall: <>
    <circle cx="55" cy="54" r="29" fill={gold} stroke="none"/>
    <path d="M14 98Q22 62 49 55L76 79Q97 23 126 43L150 97Z" fill="#43afad"/>
    <path d="M20 118Q27 66 81 89Q99 65 129 77Q154 92 145 122Z" fill="#82d751"/>
    <path d="M30 118Q27 87 68 79Q103 74 113 56L121 69Q117 84 86 90Q67 96 78 124Z" fill="#ffbb80"/>
    <path d="M39 118Q40 93 70 88Q108 81 114 69" stroke="#b06042" strokeWidth="6"/>
    <path d="M29 120Q32 88 64 84L63 94Q45 98 48 122ZM61 121Q50 96 77 86L78 101Q68 108 80 123Z" fill="#ffde90"/>
    {[[62,71,1],[115,51,.73]].map(([x,y,s],i)=><g key={i} transform={`translate(${x} ${y}) scale(${s})`}>
      <path d="M-19 10L-16-19H15L20 10Z" fill="#eb9356"/>
      <path d="M-25-17Q-11-21-9-30H9Q11-21 25-17L20-12H-20Z" fill="#e64e4d"/>
      <path d="M-6 9V-1Q0-11 6-1V9Z" fill={ink}/>
    </g>)}
    <path d="M94 110q14-27 28-9Q135 89 146 111" fill={mint}/>
    <Spark x={34} y={29} s={.8}/>
  </>,
  sydney: <>
    <circle cx="104" cy="51" r="32" fill="#ff9852" stroke="none"/>
    <path d="M15 85Q57 25 109 84M15 95Q57 35 109 94" stroke="#47547e" strokeWidth="4"/>
    <path d="M34 96V73M45 99V64M56 94V59M67 97V59M78 97V63" stroke="#47547e" strokeWidth="2"/>
    <path fill={cream} d="M24 103Q28 84 16 67Q54 66 69 98Q61 64 53 32Q103 42 106 92Q120 57 148 61Q133 78 140 103Z"/>
    <path fill="#fff" d="M35 101Q61 104 53 32Q90 62 88 97Q88 66 123 48Q110 71 119 101Z"/>
    <path d="M50 102Q68 94 77 78L91 101Q102 82 121 80Q118 90 133 101Z" fill="#8cc3f3"/>
    <path d="M20 98H147L140 113H27Z" fill="#e58c4e"/>
    {water}
    <path d="M31 37q6-7 12 0 4-10 11-8M123 32q5-6 12-2 2-6 8-6" strokeWidth="3"/>
    <Spark x={87} y={25} s={.74}/>
  </>,
  antarctica: <>
    <path fill="#88e4ff" d="M13 112L31 53L60 71L101 87L131 46L152 115Z"/>
    <path fill="white" d="M20 88L31 53L59 71L38 65L35 85L29 78ZM113 74L131 46L145 88L131 77L126 85L126 68Z" strokeWidth="2"/>
    <path d="M18 110L44 104L125 104L150 113L140 124L95 132H45L23 124Z" fill="#65b9ff"/>
    <path d="M18 110L44 101L125 104L150 113L99 120L50 118Z" fill="white"/>
    <g transform="rotate(7 84 74)">
      <path d="M52 55C50 4 115 9 115 57Q143 75 135 84Q130 91 115 78Q115 115 84 115Q51 116 51 75Q23 72 29 53Q32 44 52 55Z" fill="#262854"/>
      <path d="M84 46C51 22 53 69 65 68C42 123 127 124 103 68C116 44 100 31 84 46Z" fill="white" stroke="none"/>
      <Eyes x={83} y={54} s={1.12}/>
      <path fill="#ff9a2d" d="M75 65Q83 58 92 65L84 72Z"/>
      <path d="M62 111q5-12 19 0v7H59ZM89 114q13-15 21 1l-2 5H90Z" fill={gold}/>
      <path d="M56 69Q82 79 109 70Q117 76 110 83L104 84Q115 94 109 100L99 101L93 85Q71 87 55 81Q51 76 56 69Z" fill={rose}/>
      <path d="M66 75l-1 6m11-4-1 5m27-5 2 4" stroke="white" strokeWidth="3"/>
    </g>
    <Spark x={39} y={31} s={.9}/><Spark x={128} y={25} s={.64}/>
  </>,
};

function Tower({ x, y, s, roof = rose, wall = cream }: { x: number; y: number; s: number; roof?: string; wall?: string }) {
  return <g transform={`translate(${x} ${y}) scale(${s})`}>
    <path d="M-14 0V-50H14V0Z" fill={wall}/>
    <path d="M7-47V-2" stroke="#7052a5" opacity=".33" strokeWidth="8"/>
    <path d="M-19-48Q-10-56 0-82Q8-57 19-48L17-43H-17Z" fill={roof}/>
    <path d="M-7-55L-4-61" stroke="white" strokeWidth="3.5"/>
    <path d="M-5-22V-31Q0-40 5-31V-22Z" fill={ink}/>
    <path d="M0-81V-94L19-88L0-83Z" fill={gold}/>
  </g>;
}

function Palace({ sky = false }: { sky?: boolean }) {
  return <>
    <Tower x={83} y={101} s={.97} roof={sky ? gold : purple}/>
    <path d="M41 116V77H63V69H77V77H91V69H106V77H130V116Z" fill={sky?"#bfa1ff":"#ffbf8b"}/>
    <Tower x={45} y={114} s={.82} roof={sky ? purple : rose}/>
    <Tower x={123} y={114} s={.82} roof={sky ? purple : rose}/>
    <path d="M68 116V98Q84 75 100 98V116Z" fill="#6052a3"/>
    <path d="M84 94V114" stroke="#3c3064"/>
    <path d="M22 121Q50 106 81 115Q116 109 145 122Z" fill={mint}/>
    {sky && <><Cloud x={46} y={112} s={.93}/><Cloud x={119} y={109} s={1.05}/><Cloud x={82} y={120} s={1.2}/></>}
  </>;
}

const magic: Record<string, ReactNode> = {
  castlegate: <>
    <path d="M25 86C24 10 141 6 144 90" stroke={rose} strokeWidth="12"/>
    <path d="M30 86C31 17 135 12 138 90" stroke={gold} strokeWidth="7"/>
    <path d="M36 86C37 25 129 20 132 89" stroke={mint} strokeWidth="5"/>
    <Palace/><Spark x={32} y={35}/><Spark x={138} y={55} s={.72}/>
  </>,
  fairyforest: <>
    <path fill="#139477" d="M37 114Q7 104 24 82Q4 55 39 46Q41 20 67 30Q84 4 107 33Q141 26 135 55Q162 62 142 92Q156 117 127 120Z"/>
    <path d="M30 67Q37 56 46 63M103 39L121 52M48 40L56 38" stroke={mint} strokeWidth="5"/>
    <path d="M49 116Q61 93 59 72H111Q105 94 117 118Z" fill={cream}/>
    <path d="M69 117V100A13 13 0 0 1 95 100V117Z" fill="#a66cea"/>
    <circle cx="88" cy="104" r="2.6" fill={gold} stroke="none"/>
    <path d="M35 68C39 45 74 24 91 30Q113 34 134 68Q138 80 125 80Q83 74 43 83Q30 84 35 68Z" fill={rose}/>
    <path d="M45 68Q50 54 65 47" stroke="#ffb2b9" strokeWidth="5"/>
    <g fill="white" stroke="none"><circle cx="83" cy="47" r="9"/><circle cx="63" cy="66" r="6"/><circle cx="111" cy="59" r="8"/></g>
    <path d="M23 122Q21 99 42 112Q52 85 67 123ZM100 123Q105 100 117 108Q135 85 143 119Z" fill="#92df55"/>
    <Spark x={33} y={41}/><Spark x={130} y={25} s={.7}/><Spark x={128} y={89} s={.7}/>
  </>,
  dragoncave: <>
    <path d="M16 115Q9 91 26 77Q16 53 41 45Q43 22 73 26Q92 7 110 29Q143 26 142 59L151 84L143 121Z" fill="#9262d7"/>
    <path d="M28 115Q24 54 73 41Q128 29 138 116Z" fill="#332558"/>
    <path d="M29 106L19 76L43 84L50 119ZM119 112L144 75L151 94L142 119Z" fill="#58dcf1"/>
    <g transform="rotate(-9 86 76)">
      <path d="M52 58Q30 48 37 25Q52 43 66 35L99 36Q116 29 119 16Q133 44 110 52" fill={gold}/>
      <path d="M55 56Q62 28 90 39Q116 45 116 74Q130 89 116 109L106 124H58Q63 108 53 98Q33 79 48 67Q26 67 22 46Q41 45 55 56Z" fill={mint}/>
      <path d="M67 39L71 21L81 35L93 22L98 42Z" fill="#ffa436"/>
      <Eyes x={87} y={65} s={1.42}/>
      <path d="M65 90C64 74 90 73 112 76Q135 79 127 96Q122 109 93 106Q68 107 65 90Z" fill="#acfa87"/>
      <path d="M82 94Q92 103 115 96M95 84v2m17-2v2" strokeWidth="3.7"/>
      <path d="M81 94l4 9 6-5" fill="white" strokeWidth="2"/>
    </g>
    <path d="M29 122Q37 105 50 114Q59 105 77 116Q97 105 108 114Q125 104 137 121Z" fill={gold}/>
    <Spark x={136} y={47} s={.86}/>
  </>,
  icepalace: <>
    <path d="M20 104L23 66L52 81L57 52L84 15L111 52L116 81L145 61L150 105L121 125L50 121Z" fill="#745be3"/>
    <path fill={blue} d="M58 111V47L84 12L110 47V111Z"/>
    <path d="M58 47L84 12L110 47L84 61Z" fill="#dbffff"/>
    <path d="M84 12V61M65 54V87M99 56V88" stroke="white" strokeWidth="3"/>
    <path d="M29 111V69L44 37L61 69V116ZM107 116V69L122 37L139 69V112Z" fill="#74ebff"/>
    <path d="M29 69L44 37L61 69L46 79ZM107 69L122 37L139 69L125 79Z" fill="white"/>
    <path d="M39 86V100M117 86V100" stroke="white" strokeWidth="5"/>
    <path fill="#384999" d="M71 118V95L84 77L97 95V118Z"/>
    <path fill="white" d="M13 118Q16 100 33 107Q46 96 58 110L92 116Q109 103 118 110Q141 87 154 118L133 127L52 128Z"/>
    <Spark x={125} y={23} s={.9}/><Spark x={37} y={30} s={.6}/>
  </>,
  underwater: <>
    <path d="M24 111Q26 86 17 75M27 103Q28 92 39 82M134 118Q141 89 129 78M138 103Q138 90 152 87" stroke="#ff7a7f" strokeWidth="9"/>
    <path d="M78 115C27 104 21 64 39 63C26 46 39 30 57 37C62 9 105 9 110 37C134 29 143 49 129 64C151 63 131 108 91 115Z" fill="#fa76ae"/>
    <path d="M56 37L76 99L39 63M110 37L92 99L129 64" stroke="#ba3686" strokeWidth="5"/>
    <path d="M52 44L66 81M115 44L102 81M78 29Q92 22 99 37" stroke="#ffc1ef" strokeWidth="6"/>
    <path d="M27 105Q64 89 140 103Q132 128 85 129Q48 130 27 105Z" fill="#a15de7"/>
    <circle cx="85" cy="87" r="27" fill="#b8f4ff"/>
    <circle cx="81" cy="82" r="22" fill="white" stroke="none"/>
    <Eyes x={86} y={87} s={1.02}/>
    <path d="M34 108Q49 118 82 119Q121 120 135 106" stroke="#ffabea" strokeWidth="7"/>
    <g strokeWidth="2.2" fill="#98edff"><circle cx="26" cy="43" r="8"/><circle cx="40" cy="22" r="5"/><circle cx="139" cy="31" r="6"/></g>
    <Spark x={123} y={57} s={.85}/>
  </>,
  cloudcity: <>
    <circle cx="57" cy="51" r="30" fill="#ffb73e" stroke="none"/>
    <Palace sky/>
    <Spark x={25} y={46} s={.9}/><Spark x={142} y={34} s={.75}/>
    <path d="M41 99Q53 101 62 92M101 103Q110 94 117 96" stroke="white" strokeWidth="4"/>
  </>,
  sweetworkshop: <>
    <g transform="rotate(-17 40 87)">
      <path d="M34 65V118" strokeWidth="9"/><path d="M34 65V118" stroke="white" strokeWidth="3"/>
      <circle cx="34" cy="53" r="21" fill={rose}/>
      <path d="M34 52C38 46 44 56 35 60C22 65 16 40 35 39Q53 39 50 59" stroke="white" strokeWidth="5"/>
    </g>
    <path d="M46 82L56 119Q85 132 119 121L130 80Z" fill="#9861de"/>
    <path d="M60 88l6 26M76 93L78 118M94 93L93 118M113 90l-5 25" stroke="#df9ff4" strokeWidth="6"/>
    <path d="M45 69Q42 54 62 50Q61 29 85 32Q114 29 117 49Q135 47 132 67C153 77 130 101 114 89Q102 101 88 90Q72 99 60 88C33 98 22 76 45 69Z" fill="#ff8fc4"/>
    <path d="M45 67Q72 60 111 64M63 49Q77 44 98 46" stroke="#ffd2e4" strokeWidth="6"/>
    <path d="M88 25Q87 12 103 11" strokeWidth="4"/>
    <circle cx="86" cy="31" r="14" fill="#ff394f"/>
    <circle cx="81" cy="26" r="4" fill="white" stroke="none"/>
    <Eyes x={89} y={72} s={1.18}/>
    <path d="M55 71l3 4m48-26 5 3m7 20 4-4" stroke={gold} strokeWidth="5"/>
    <Spark x={138} y={40} s={.96}/>
  </>,
  giantlibrary: <>
    <path d="M24 39H55V107H24Z" fill="#eb566a"/>
    <path d="M54 26H77V104H54Z" fill="#58d6ce"/>
    <path d="M82 41L106 34L124 97L104 101Z" fill={purple}/>
    <path d="M28 53H50M59 39H73M90 52L104 48" stroke={gold} strokeWidth="4"/>
    <path d="M15 79Q52 65 82 90Q114 65 151 79V123Q110 117 86 131Q58 117 15 124Z" fill="#9b43af"/>
    <path d="M21 68Q54 60 82 82Q117 60 144 68V114Q118 108 84 125Q57 110 21 114Z" fill={cream}/>
    <path d="M82 83L84 123M34 82Q54 81 67 91M34 95Q54 94 67 103M101 101L130 93" stroke="#bf7f52" strokeWidth="3"/>
    <path d="M88 113Q127 77 137 28Q100 36 95 80L103 78L93 89Z" fill={blue}/>
    <path d="M94 101L121 56" strokeWidth="3"/>
    <Spark x={89} y={31}/><Spark x={40} y={20} s={.7}/>
  </>,
  nightcarnival: <>
    <circle cx="86" cy="65" r="50" fill="#473880"/>
    <circle cx="86" cy="65" r="42" stroke="#f9956e" strokeWidth="5"/>
    {Array.from({length:8},(_,i)=><g key={i} transform={`rotate(${i*45} 86 65)`}>
      <path d="M86 65V19" stroke="#ffc578" strokeWidth="3.4"/>
      <g transform={`rotate(${-i*45} 86 19)`}>
        <rect x="76" y="11" width="20" height="20" rx="7" fill={[rose,gold,mint,blue][i%4]}/>
        <path d="M82 18H90" stroke="white" strokeWidth="4"/>
      </g>
    </g>)}
    <path d="M59 124L86 65L113 124ZM48 124H126" strokeWidth="10"/>
    <path d="M59 124L86 65L113 124M48 124H126" stroke={gold} strokeWidth="4.5"/>
    <circle cx="86" cy="66" r="12" fill={rose}/>
    <path d="M18 118L18 98H53V121ZM122 120V98H153V118Z" fill={cream}/>
    <path d="M24 102V117M36 101V118M48 101V118M129 102V117M139 101V118M149 101V115" stroke={rose} strokeWidth="5"/>
    <path d="M13 98L34 77L57 98ZM118 98L138 77L157 98Z" fill={rose}/>
    <Spark x={28} y={34}/><Spark x={146} y={41} s={.8}/>
  </>,
};

const skies: Record<string, [string,string]> = {
  newyork: ["#6ed9ff","#ffdfa7"], amazon: ["#67e5ca","#e4f697"], paris: ["#ffb1d7","#ffdfa2"],
  marrakech: ["#ffb8a8","#ffdf99"], giza: ["#ffd354","#ffdb9c"], tokyo: ["#ffb1d7","#ffebbc"],
  greatwall: ["#5bdfff","#ffedbb"], sydney: ["#6fc8fa","#fff6a2"], antarctica: ["#7f89ff","#67fff3"],
  castlegate: ["#ffc2ec","#a7dcff"], fairyforest: ["#54d1a7","#f7ed85"], dragoncave: ["#ffa152","#f44987"],
  icepalace: ["#9790ff","#8fffff"], underwater: ["#5fedfa","#137ac9"], cloudcity: ["#62c6ff","#ffc3ec"],
  sweetworkshop: ["#ffcf89","#ff8dbe"], giantlibrary: ["#ffc084","#ffd978"], nightcarnival: ["#2e2467","#9772e2"],
};

export function DestinationSticker({ place }: { place: string }) {
  const id = useId();
  const stop=timeSticker(place);
  const art = journey[place] ?? magic[place] ?? (stop && <g transform="translate(4 1)">{stop}</g>);
  const sky = skies[place] ?? (stop ? ["#9bdffc","#fff0b9"] : undefined);
  if (!art || !sky) return <PlaceEmblem place={place} />;
  return (
    <svg className="place-emblem" viewBox="0 0 168 144" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stopColor={sky[0]}/><stop offset="1" stopColor={sky[1]}/>
        </linearGradient>
        <filter id={id+"-cut"} x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
          <feMorphology in="SourceAlpha" operator="dilate" radius="4" />
          <feGaussianBlur stdDeviation="1.5" />
          <feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 15 -6" />
          <feMerge><feMergeNode/><feMergeNode in="SourceGraphic"/></feMerge>
        </filter>
      </defs>
      <g filter={`url(#${id}-cut)`} stroke={ink} strokeWidth="3.6" fill="none" strokeLinejoin="round" strokeLinecap="round">
        <path d="M24 91C15 54 42 20 82 23C121 16 150 53 143 92Q138 123 90 123Q31 127 24 91Z" fill={`url(#${id})`} stroke="none"/>
        {art}
      </g>
    </svg>
  );
}
