import React, { useId, type ReactNode } from "react";
import { PlaceEmblem } from "./PlaceEmblem";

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

const time: Record<string, ReactNode> = {
  "time-dinovalley": <>
    <path d="M12 116L40 53H61L92 116Z" fill="#8b62d9"/>
    <path d="M40 53H61L70 72Q64 80 59 69Q55 92 48 72Q40 84 33 69Z" fill="#ff7a45"/>
    <Cloud x={45} y={39} s={.62}/>
    <path d="M36 119Q21 111 17 92Q34 103 46 91Q58 74 84 77Q94 69 90 47Q88 17 116 17Q147 17 150 42Q151 61 128 61Q119 61 120 72Q127 98 118 122H101V112H76V122H56V113Q46 121 36 119Z" fill="#7fdc5b"/>
    <path d="M99 62Q105 82 95 94Q82 106 62 100Q83 112 104 101Q117 90 111 63Z" fill="#c9f98f" stroke="none"/>
    <path d="M51 98L59 89L64 99M69 90L77 81L83 92" stroke="#2fa866" strokeWidth="4.5"/>
    <Eyes x={113} y={35} s={1.06}/>
    <path d="M127 51Q136 54 143 48M140 36V37" strokeWidth="3.4"/>
    <path d="M14 124Q17 104 31 115Q41 101 52 124ZM111 124Q115 105 128 114Q142 98 151 124Z" fill={mint}/>
    <path d="M62 124Q59 103 72 102Q85 104 82 124Z" fill={cream}/>
    <path d="M69 112h1m6 6h1" stroke="#ff9852" strokeWidth="5"/>
    <Spark x={83} y={29} s={.8}/>
  </>,
  "time-mammoth": <>
    <path fill="#88e4ff" d="M12 116L30 55L54 78L82 34L118 76L138 52L155 116Z"/>
    <path fill="white" d="M22 83L30 55L48 73L38 72L33 82L28 76Z" strokeWidth="2.4"/>
    <path d="M35 121Q25 78 41 52Q51 22 77 22Q105 22 114 53Q126 80 118 121Z" fill="#a8603c"/>
    <path d="M45 60Q36 47 25 55Q14 66 20 83Q28 101 44 89Q50 76 45 60ZM109 60Q118 47 129 55Q140 66 134 83Q126 101 110 89Q104 76 109 60Z" fill="#c87c50"/>
    <path d="M49 43Q50 18 70 24Q74 8 87 22Q105 19 105 44Q96 34 91 45Q83 33 77 46Q70 34 63 45Q56 35 49 43Z" fill="#6f3c30"/>
    <Eyes x={77} y={60} s={1.12}/>
    <path d="M66 80Q64 91 53 90Q43 88 42 74Q32 79 32 92Q35 108 52 109Q62 108 68 101ZM95 82Q104 84 104 100Q96 100 88 97Z" fill={cream}/>
    <path d="M64 74Q61 99 68 109Q80 126 102 121Q124 115 127 87L110 82Q108 100 98 103Q90 104 89 92L90 74Z" fill="#c87c50"/>
    <path d="M67 87Q75 91 84 88M69 99Q77 102 85 98" stroke="#8b4c31" strokeWidth="3"/>
    <path d="M106 87L109 58Q110 50 105 47Q91 40 96 29Q102 19 116 25L131 32Q138 36 137 46L131 90Q119 96 106 87Z" fill={rose}/>
    <path d="M95 32Q99 40 106 42Q110 32 104 23Q97 23 95 32Z" fill={cream}/>
    <path d="M111 53Q121 58 135 54M109 67Q120 72 133 68" stroke={cream} strokeWidth="5"/>
    <path d="M104 80Q118 87 135 82L133 94Q117 98 102 91Z" fill={cream}/>
    <path d="M14 124Q22 104 40 113Q55 105 68 118Q90 108 105 118Q128 105 153 123Q119 132 84 131Q42 132 14 124Z" fill="white"/>
    <Spark x={29} y={35} s={.86}/><Spark x={145} y={105} s={.6}/>
  </>,
  "time-cave-paintings": <>
    <path d="M14 120L22 75L41 38L72 19L108 23L136 47L151 84L153 120Z" fill="#f0935c"/>
    <path d="M22 75L41 38L72 19L64 38L45 52L39 78ZM136 47L151 84L153 120H138L134 82Z" fill="#c9624c"/>
    <path d="M33 120V88Q36 47 80 45Q125 47 129 91V120Z" fill="#4b2a5e"/>
    <path d="M47 120Q46 72 80 64Q111 69 114 120Z" fill="#6c3f7d" stroke="none"/>
    <g fill={rose} stroke="none" transform="translate(52 84) rotate(-14)"><path d="M-7 1Q-8-6 0-6T7 1Q7 11 0 11T-7 1Z"/><path d="M-5-2L-8-12M-1-4L-2-15M3-4L5-14M6 1L12-6" stroke={rose} strokeWidth="4"/></g>
    <g transform="translate(3 3) rotate(-9 104 82)">
      <path d="M77 95L62 112M85 97L76 116M113 92L132 107M107 96L118 116" strokeWidth="10"/>
      <path d="M77 95L62 112M85 97L76 116M113 92L132 107M107 96L118 116" stroke={gold} strokeWidth="4"/>
      <path d="M68 78Q82 70 102 76Q111 70 117 57L112 50L122 52Q135 50 146 62Q146 69 134 69Q130 71 126 83Q121 100 105 98Q91 93 80 99Q66 97 68 85L59 75Z" fill={gold}/>
      <path d="M121 53Q113 43 117 31M115 42L107 37M127 53Q129 43 139 36M131 45L130 34" strokeWidth="9"/>
      <path d="M121 53Q113 43 117 31M115 42L107 37M127 53Q129 43 139 36M131 45L130 34" stroke={cream} strokeWidth="3.6"/>
      <path d="M81 83h1m9 4h1m6-5h1" stroke="#e8703e" strokeWidth="5.5"/>
      <circle cx="131" cy="60" r="2.4" fill={ink} stroke="none"/>
    </g>
    <path d="M12 123Q31 108 54 118Q91 110 115 119Q140 110 155 123Q126 131 84 130Q40 131 12 123Z" fill="#ffcf7d"/>
    <path d="M57 35L68 29" stroke="#ffd0a0" strokeWidth="5"/>
    <Spark x={28} y={36} s={.86}/>
  </>,
  "time-flying-sandals": <>
    <circle cx="49" cy="56" r="29" fill="#ffb73e" stroke="none"/>
    <path d="M121 114V49H145V114ZM115 38H151V50H115Z" fill={cream}/>
    <path d="M129 57V106M137 57V106" stroke="#d9b98c" strokeWidth="4"/>
    <path d="M12 123Q31 107 80 112Q130 107 154 122Q126 132 84 131Q40 132 12 123Z" fill="#f2784f"/>
    <path d="M36 122Q82 114 131 121" stroke={cream} strokeWidth="4"/>
    <g transform="rotate(-12 88 84)">
      <ellipse cx="75" cy="62" rx="24" ry="9" strokeWidth="12"/><ellipse cx="75" cy="62" rx="24" ry="9" stroke={rose} strokeWidth="5"/>
      <path d="M96 68L121 98M108 98Q109 78 125 80Q138 83 139 97" strokeWidth="13"/>
      <path d="M96 68L121 98M108 98Q109 78 125 80Q138 83 139 97" stroke={rose} strokeWidth="6"/>
      <path d="M50 99Q45 78 50 61Q58 70 71 71Q73 88 91 99Z" fill="#d9713a"/>
      <path d="M47 96Q72 105 96 99Q124 92 147 93Q153 107 141 112H56Q45 109 47 96Z" fill={gold}/>
      <path d="M60 105H134" stroke="#fff0a8" strokeWidth="3.5"/>
      <path d="M71 82Q78 57 64 41Q48 21 19 17Q19 32 32 39Q19 38 17 42Q20 57 36 60Q26 61 27 66Q41 84 71 82Z" fill="white"/>
      <path d="M35 41Q51 45 59 59M38 61Q51 61 61 71" stroke="#8cc3f3" strokeWidth="4.4"/>
    </g>
    <Spark x={99} y={35}/>
  </>,
  "time-snail-knights": <>
    <path d="M22 116V36" strokeWidth="8"/><path d="M22 116V38" stroke={cream} strokeWidth="2.6"/>
    <path d="M22 35Q35 28 45 36T67 35L58 47L65 59Q53 66 43 59T22 60Z" fill={purple}/>
    <path d="M32 47h12" stroke={gold} strokeWidth="6"/>
    <path d="M12 121Q40 103 82 112Q128 104 155 121Q126 132 84 131Q40 132 12 121Z" fill="#43c281"/>
    <path d="M21 119Q41 108 57 104Q88 106 96 84Q98 55 119 55Q142 58 140 84Q143 119 111 121Z" fill="#c4f06b"/>
    <path d="M37 115Q84 120 119 112" stroke="#7fc93f" strokeWidth="4"/>
    <circle cx="65" cy="76" r="35" fill="#ff8e4e"/>
    <path d="M42 57Q54 45 70 47" stroke="#ffd0a0" strokeWidth="6"/>
    <path d="M89 101C49 113 34 63 66 58C93 57 91 92 69 90C54 87 59 71 70 75" stroke={ink} strokeWidth="4.4"/>
    <path d="M108 32Q95 9 72 23Q79 25 81 31Q72 32 70 40Q90 37 106 43Z" fill={rose}/>
    <path d="M89 72Q86 33 116 32Q147 33 145 72Q117 80 89 72Z" fill="#b9d6f5"/>
    <path d="M98 55Q100 42 112 40" stroke="white" strokeWidth="5"/>
    <path d="M94 57Q117 50 141 57V77Q117 87 94 77Z" fill="#3a3568"/>
    <Eyes x={118} y={67} s={.98}/>
    <path d="M86 77Q117 88 148 77V87Q117 99 86 87Z" fill={gold}/>
    <path d="M111 104Q121 110 129 101" strokeWidth="3.6"/>
    <Spark x={144} y={27} s={.8}/>
  </>,
  "time-wing-workshop": <>
        <Cloud x={37} y={99} s={.78}/><Cloud x={130} y={107} s={.82}/>
    <path d="M84 40Q50 13 10 57Q14 66 13 78Q27 65 40 78Q50 65 62 78Q72 68 84 74Q96 68 106 78Q118 65 128 78Q141 65 155 78Q154 66 158 57Q118 13 84 40Z" fill={gold}/>
    <path d="M84 40Q56 34 13 78M84 40Q66 44 40 78M84 40Q74 52 62 78M84 40Q112 34 155 78M84 40Q102 44 128 78M84 40Q94 52 106 78" stroke="#b9602f" strokeWidth="3.4"/>
    <path d="M29 48Q46 32 63 36M107 35Q121 34 134 44" stroke="#fff3b8" strokeWidth="5"/>
    <path d="M40 78L62 101M128 78L106 101" strokeWidth="3.2"/>
    <path d="M63 101Q59 67 84 65Q109 67 105 101Z" fill="white"/>
    <path d="M75 66Q70 53 79 56Q82 46 87 56Q97 52 93 66Z" fill={rose}/>
    <Eyes x={84} y={82} s={.98}/>
    <path d="M77 93Q84 87 91 93L84 101Z" fill="#ff9a2d"/>
    <path d="M58 100H110L103 126H65Z" fill="#c9764a"/>
    <path d="M62 110H106M76 102L78 124M92 102L90 124" stroke="#ffbd87" strokeWidth="3.6"/>
    <path d="M54 98H114V106H54Z" fill="#ff8e4e"/>
    <Spark x={35} y={27} s={.8}/><Spark x={139} y={27} s={.7}/>
  </>,
  "time-turtle-island": <>
    <circle cx="47" cy="50" r="27" fill="#ff9852" stroke="none"/>
    <path d="M100 98Q98 62 114 48Q123 35 138 42Q156 50 151 70Q146 86 131 86L127 113H96Z" fill="#8ee66a"/>
    <path d="M12 108Q15 57 65 55Q111 56 117 108Z" fill="#1fae83"/>
    <path d="M42 62L52 79H78L88 62M52 79L40 105M78 79L90 105M22 83L46 92M108 83L84 92" stroke="#0b7566" strokeWidth="4.4"/>
    <path d="M30 71Q43 53 64 53Q87 53 100 71Q88 65 80 71Q70 64 61 71Q46 64 30 71Z" fill="#ffdf8a"/>
    <Palm x={65} y={27} s={.92}/>
    <path d="M11 104Q61 113 118 103L117 115H14Z" fill="#c9f98f"/>
    <Eyes x={127} y={60} s={.94}/>
    <path d="M122 74Q133 81 143 73Q141 85 132 84Q124 83 122 74Z" fill={rose} strokeWidth="3"/>
    {water}
    <path d="M98 109Q111 94 122 111Q115 121 98 109Z" fill="#8ee66a"/>
    <Spark x={109} y={29} s={.8}/>
  </>,
  "time-steam-sheep": <>
    <path d="M12 119Q36 104 80 111Q128 104 155 119Q126 132 84 131Q40 132 12 119Z" fill="#82d751"/>
    <path d="M17 121H150" strokeWidth="8"/><path d="M19 121H148" stroke="#d99a66" strokeWidth="3"/>
    <path d="M94 58H138V108H94Z" fill="#e8483f"/>
    <path d="M103 68H128V86H103Z" fill="#aef0ff"/>
    <path d="M87 47H147L143 59H91Z" fill={gold}/>
    <path d="M31 73H97V108H31Q21 91 31 73Z" fill={rose}/>
    <path d="M38 81H88" stroke="#ffb2b9" strokeWidth="5"/>
    <path d="M72 74V107" stroke={gold} strokeWidth="6"/>
    <path d="M39 74L36 56H60L57 74Z" fill="#3a3568"/>
    <path d="M32 50H64V59H32Z" fill={gold}/>
    <path d="M28 98L11 118H38Z" fill={gold}/>
    <circle cx="48" cy="110" r="12" fill={blue}/><circle cx="78" cy="110" r="12" fill={blue}/><circle cx="117" cy="106" r="17" fill={blue}/>
    <path d="M48 110H117" strokeWidth="7"/><path d="M48 110H117" stroke={gold} strokeWidth="2.6"/>
    <g transform="translate(58 29)">
      <path d="M-24 14Q-38 11-32-1Q-34-15-19-14Q-10-26 2-17Q17-24 22-11Q36-9 30 5Q31 18 17 15Q6 23-4 15Q-15 21-24 14Z" fill="white"/>
      <path d="M-13-7Q-27-9-27-1Q-20 4-12 1ZM13-7Q27-9 27-1Q20 4 12 1Z" fill="#51497f"/>
      <path d="M-13-8Q0-15 13-8Q16 13 0 14Q-16 13-13-8Z" fill="#51497f"/>
      <Eyes x={0} y={-1} s={.72}/>
    </g>
    <g transform="translate(113 25) scale(.62)">
      <path d="M-24 14Q-38 11-32-1Q-34-15-19-14Q-10-26 2-17Q17-24 22-11Q36-9 30 5Q31 18 17 15Q6 23-4 15Q-15 21-24 14Z" fill="white" strokeWidth="5"/>
      <path d="M-13-8Q0-15 13-8Q16 13 0 14Q-16 13-13-8Z" fill="#51497f" strokeWidth="5"/>
      <path d="M-5-1V0M5-1V0" stroke="white" strokeWidth="6"/>
    </g>
    <Spark x={145} y={35} s={.8}/>
  </>,
  "time-moon-orchard": <>
    <circle cx="136" cy="38" r="18" fill={blue}/>
    <path d="M122 27Q132 19 139 27Q138 37 129 37Q124 41 119 37ZM139 44Q147 38 153 42Q149 54 140 55Z" fill={mint} strokeWidth="2.2"/>
    <path d="M12 121Q22 91 82 90Q143 91 155 121Q126 132 84 131Q38 132 12 121Z" fill="#fff0c9"/>
    <path d="M36 118Q82 128 137 117" stroke="#e2c79a" strokeWidth="5"/>
    <ellipse cx="38" cy="109" rx="10" ry="4.5" fill="#d8b98c"/>
    <path d="M62 105Q72 93 68 72H82Q81 94 91 105Z" fill="#c9764a"/>
    <path d="M72 78L58 66M79 78L92 66" strokeWidth="8"/><path d="M72 78L58 66M79 78L92 66" stroke="#c9764a" strokeWidth="3"/>
    <path d="M42 73Q22 71 27 52Q22 34 42 32Q50 12 70 19Q90 8 101 27Q118 31 113 50Q117 69 98 72Q87 82 74 73Q58 82 42 73Z" fill={mint}/>
    <path d="M37 45Q40 37 49 36M68 28Q75 25 81 28" stroke="#b5ffdf" strokeWidth="5"/>
    {[[49,56],[72,46],[95,55],[86,30]].map(([x,y])=><g key={x}><circle cx={x} cy={y} r="9" fill="#ff8a3d"/><path d={`M${x!-4} ${y!-3}h1`} stroke="white" strokeWidth="4"/></g>)}
    <path d="M106 108Q104 98 112 98Q113 90 122 94Q131 88 134 98Q142 98 139 108Z" fill="#ff8a3d"/>
    <path d="M101 106H144L139 125H106Z" fill="#a15de7"/>
    <path d="M108 114H137" stroke="#dcb8ff" strokeWidth="4"/>
    <Spark x={26} y={90} s={.72}/><Spark x={126} y={76} s={.72}/><Spark x={32} y={24} s={.66}/>
  </>,
};

const skies: Record<string, [string,string]> = {
  newyork: ["#6ed9ff","#ffdfa7"], amazon: ["#67e5ca","#e4f697"], paris: ["#ffb1d7","#ffdfa2"],
  marrakech: ["#ffb8a8","#ffdf99"], giza: ["#ffd354","#ffdb9c"], tokyo: ["#ffb1d7","#ffebbc"],
  greatwall: ["#5bdfff","#ffedbb"], sydney: ["#6fc8fa","#fff6a2"], antarctica: ["#7f89ff","#67fff3"],
  castlegate: ["#ffc2ec","#a7dcff"], fairyforest: ["#54d1a7","#f7ed85"], dragoncave: ["#ffa152","#f44987"],
  icepalace: ["#9790ff","#8fffff"], underwater: ["#5fedfa","#137ac9"], cloudcity: ["#62c6ff","#ffc3ec"],
  sweetworkshop: ["#ffcf89","#ff8dbe"], giantlibrary: ["#ffc084","#ffd978"], nightcarnival: ["#2e2467","#9772e2"],
  "time-dinovalley": ["#ffc48a","#fff0a6"], "time-mammoth": ["#7f9dff","#c4f6ff"],
  "time-cave-paintings": ["#ffb1d7","#ffdf99"], "time-flying-sandals": ["#5fd0ff","#ffe7b0"],
  "time-snail-knights": ["#ffb1d7","#ffedbb"], "time-wing-workshop": ["#5bc8ff","#d6f6ff"],
  "time-turtle-island": ["#7fe0ff","#fff0ae"], "time-steam-sheep": ["#ffb18a","#ffe7a6"],
  "time-moon-orchard": ["#2e2467","#7f62d8"],
};

export function DestinationSticker({ place }: { place: string }) {
  const id = useId();
  const art = journey[place] ?? magic[place] ?? time[place];
  const sky = skies[place];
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
