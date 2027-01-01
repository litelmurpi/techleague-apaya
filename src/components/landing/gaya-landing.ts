// Gaya landing di atas token dashboard (gaya.ts). --p, --m, --c, dan --jarak diisi oleh gerak.tsx; tanpa itu semua isi tampil di keadaan akhirnya.
export const GAYA_LANDING = `
.ld{--espresso:#251C18;--cream:#F7F2E8;--tepi:clamp(10px,1.6vw,30px);--sisi:calc(var(--tepi) + clamp(8px,2vw,34px));font-size:17px;line-height:1.55;overflow-x:clip}
.ld section,.ld article{scroll-margin-top:0}
.ld-lebar{width:100%;max-width:1840px;margin-inline:auto;padding-inline:var(--sisi)}
.ld h1{max-width:11.5ch;font-size:clamp(42px,min(6.3vw,12.4svh),108px);font-weight:600;line-height:1;letter-spacing:-.05em;text-wrap:balance}
.ld h2{font-size:clamp(32px,4.4vw,62px);font-weight:600;line-height:1.04;letter-spacing:-.04em;text-wrap:balance}
.ld h3{font-weight:600;letter-spacing:-.02em;text-wrap:balance}
.ld-isi{color:var(--cb-muted);text-wrap:pretty}
.ld .ld-btn{height:52px;padding:0 24px;font-size:16px}
.ld-atas{position:sticky;top:0;z-index:30;padding-block:12px;background:color-mix(in srgb,var(--cb-bg) 96%,transparent)}
html.lenis{height:auto;scroll-behavior:auto!important}
.ld section:focus{outline:none}
.ld-baca{position:absolute;left:0;bottom:0;width:100%;height:2px;background:var(--espresso);transform:scaleX(0);transform-origin:0 0}
.ld-tautan{display:flex;align-items:center;min-height:44px;padding:0 14px;border-radius:99px;font-size:15px;font-weight:600;color:var(--cb-muted);transition:background-color .2s,color .2s}
.ld-tautan:hover{background:var(--cb-well);color:var(--cb-text)}
.ld-menu{position:absolute;right:0;top:calc(100% + 10px);width:min(280px,calc(100vw - 32px));padding:8px;border-radius:22px;background:var(--cb-float);box-shadow:var(--cb-shadow-pop),inset 0 0 0 1px var(--cb-line);visibility:hidden;opacity:0;transform:translateY(-6px);transition:opacity .18s,transform .18s,visibility 0s .18s}
.ld-menu[data-buka=true]{visibility:visible;opacity:1;transform:none;transition:opacity .18s,transform .18s}
.ld-kartu{border-radius:26px;background:var(--cb-float);box-shadow:inset 0 0 0 1px var(--cb-line),var(--cb-shadow)}

/* satu bagian satu layar */
.ld-layar,.ld-tahan{display:flex;min-height:100svh;flex-direction:column;justify-content:center;padding-block:96px 44px}
.ld-pembuka{display:grid;align-items:end;gap:26px 48px;padding:clamp(28px,6svh,64px) var(--sisi) clamp(32px,7svh,72px)}
.ld-pembuka .ld-isi{max-width:40ch;font-size:clamp(17px,1.45vw,23px);line-height:1.5}
.ld-panggung .ld-tahan{min-height:0;padding:0 var(--tepi) 24px}
.ld-demo{position:relative;width:100%;height:clamp(520px,calc(100svh - 96px),1100px)}
.ld-demo iframe{display:block;width:100%;height:100%;border:0;border-radius:28px;background:#efefed;box-shadow:0 0 0 1px var(--cb-line-2),0 44px 90px -50px rgba(37,28,24,.6)}
.ld-demo::after{content:"";position:absolute;inset:0;border-radius:28px;background:#efefed url(/images/kedai/demo.webp) top/cover no-repeat;pointer-events:none;transition:opacity .35s ease-out}
.ld-demo[data-siap]::after{opacity:0}
@media(max-width:639px){.ld-demo::after{background-image:url(/images/kedai/hp-demo.webp)}}

.ld-dek{display:grid;gap:16px;margin-top:clamp(24px,4.4svh,48px)}
.ld-banding tr{border-top:1px solid var(--cb-line);vertical-align:top}
.ld-banding thead tr{border-top:0}
.ld-banding tbody :is(th,td){padding:clamp(12px,1.9svh,18px) 20px;font-size:15.5px;line-height:1.4;font-weight:500}
.ld-banding tbody th{width:25%;font-weight:600}.ld-banding tbody td{width:37.5%}
.ld-banding tbody tr{--r:clamp(0,calc(var(--p,1)*7 - var(--i) - .4),1)}
.ld-tanpa{color:var(--cb-faint)}
.ld-tanpa>span:last-child{background:linear-gradient(currentColor,currentColor) 0 56%/calc(var(--r)*100%) 1.5px no-repeat}
.ld-dengan{opacity:calc(.12 + .88*var(--r));transform:translateX(calc((1 - var(--r))*22px))}
@media(max-width:767.98px){.ld-dek{grid-template-columns:minmax(0,1fr)}.ld-banding tbody tr{display:grid;gap:4px;padding:16px 20px}.ld-banding tbody :is(th,td){width:auto;padding:0}}
@media(min-width:640px) and (max-width:1023.98px){.ld-dek{grid-template-columns:repeat(2,minmax(0,1fr))}}

/* fitur bertumpuk */
.ld-kepala{padding:clamp(96px,14svh,150px) calc(var(--sisi) - var(--tepi)) clamp(32px,6svh,60px)}
.ld-fitur{padding:20px var(--tepi) 24px}
.ld-tumpuk{display:grid;gap:18px}
.ld-lembar{--c:0;--m:1;position:relative;display:grid;align-content:center;gap:22px;overflow:hidden;padding:clamp(22px,3vw,48px);border-radius:32px;background:#fcfcfb;box-shadow:inset 0 0 0 1px var(--cb-line),0 -18px 44px -30px rgba(37,28,24,calc(.35*(1 - var(--c))));transform-origin:50% 0}
.ld-lembar::after{content:'';position:absolute;inset:0;border-radius:inherit;background:#d9d6d0;opacity:calc(var(--c)*.55);pointer-events:none}
.ld-penjelasan h3{margin-top:18px;font-size:clamp(27px,3.1vw,46px);line-height:1.08;letter-spacing:-.036em}
.ld-penjelasan>.ld-isi{margin-top:14px}
.ld-penjelasan ul{display:grid;gap:11px;margin-top:20px;padding-top:20px;border-top:1px solid var(--cb-line-2);font-size:16px;line-height:1.45}
.ld-layarnya{display:grid;min-width:0;min-height:0;place-items:center;padding:clamp(10px,1.6vw,26px);border-radius:24px;background:#efefed}
.ld-layarnya img{display:block;width:auto;height:auto;max-width:100%;max-height:100%;border-radius:14px;transform:translateY(calc((1 - var(--m))*70px)) scale(calc(.94 + .06*var(--m)))}

/* HP */
.ld-hp{flex:none;overflow:hidden;width:min(300px,calc((100svh - 260px)*.478));min-width:216px;border:8px solid var(--espresso);border-radius:46px;background:#efefed;box-shadow:0 34px 60px -34px rgba(37,28,24,.6)}
.ld-hp img{display:block;width:100%;height:auto;border-radius:37px}
.ld-geser{background:#e6e5e1}
.ld-geser .ld-tahan{gap:26px}
.ld-rel{display:flex;gap:clamp(24px,4vw,64px);align-items:center;overflow-x:auto;padding-inline:var(--sisi);scroll-snap-type:x mandatory;scroll-padding-inline:var(--sisi);scrollbar-width:none}
.ld-rel::-webkit-scrollbar{display:none}
.ld-rel>li{flex:none;scroll-snap-align:start}
.ld-hp-judul{width:min(78vw,520px)}
.ld-hp-isi{display:grid;gap:18px;width:min(74vw,300px)}
.ld-hp-teks h3{font-size:22px;line-height:1.15}
.ld-hp-teks p{margin-top:8px;font-size:16px;line-height:1.45}
.ld-maju{display:none}

.ld-geseran{width:100%;height:44px;margin:0;accent-color:var(--espresso);cursor:pointer}
.ld-tanda{display:inline-flex;flex:none;align-items:center;gap:6px;padding:5px 12px;border-radius:99px;background:var(--cb-up-soft);color:var(--cb-up);font-size:13.5px;font-weight:700}
.ld-tanda.is-tahan{background:var(--cb-warn-soft);color:var(--cb-warn)}
.ld-centang{display:grid;flex:none;place-items:center;width:28px;height:28px;border-radius:50%;background:var(--cb-up-soft);color:var(--cb-up)}
.ld-centang.is-tidak{background:var(--cb-well);color:var(--cb-faint)}
.ld-ubin{display:grid;gap:14px;margin-top:clamp(24px,4.4svh,48px)}
.ld-ubin li{display:grid;align-content:space-between;gap:26px;padding:22px;transition:transform .35s cubic-bezier(.16,1,.3,1),background-color .25s,color .25s}
.ld-ubin li:hover{background:var(--espresso);color:var(--cream);transform:translateY(-5px)}
.ld-ubin li:hover .ld-isi{color:color-mix(in srgb,var(--cream) 80%,transparent)}
@media(min-width:640px){.ld-ubin{grid-template-columns:repeat(2,minmax(0,1fr))}}
.ld-langkah{position:relative;display:grid;gap:26px;margin-top:clamp(32px,7svh,76px)}
.ld-langkah li{--r:clamp(0,calc(var(--p,1)*6.4 - var(--i) - .1),1)}
.ld-langkah h3{margin-top:18px;font-size:21px}
.ld-langkah p{margin-top:4px;font-size:16px;line-height:1.45}
.ld-nomor{display:grid;place-items:center;width:68px;height:68px;border-radius:50%;background:color-mix(in srgb,var(--espresso) calc(var(--r)*100%),#f8f8f6);color:color-mix(in srgb,var(--cream) calc(var(--r)*100%),var(--cb-muted))}

.ld-tanya>summary{display:flex;align-items:center;justify-content:space-between;gap:20px;min-height:clamp(56px,8svh,70px);cursor:pointer;font-size:18px;font-weight:600;letter-spacing:-.01em}
.ld-tanya[open] .ld-tambah,.ld-tanya:not([open]) .ld-kurang{display:none}
.ld-tanya{interpolate-size:allow-keywords}
.ld-tanya::details-content{height:0;overflow:clip;opacity:0;transition:height .3s cubic-bezier(.16,1,.3,1),opacity .2s,content-visibility .3s allow-discrete}
.ld-tanya[open]::details-content{height:auto;opacity:1}

@media(min-width:1024px){
  .ld-pembuka{grid-template-columns:minmax(0,7fr) minmax(0,5fr)}
  .ld-dek{grid-template-columns:repeat(4,minmax(0,1fr))}
  .ld-lembar{grid-template-columns:minmax(0,5fr) minmax(0,8fr);grid-template-rows:minmax(0,1fr);align-content:stretch;gap:clamp(28px,3.4vw,60px)}
  .ld-layarnya{grid-template-rows:minmax(0,1fr)}
  .ld-penjelasan{display:flex;flex-direction:column;justify-content:center}
  .ld-penjelasan>p:first-child{margin-bottom:auto}
  .ld-penjelasan ul{margin-bottom:auto}
  .ld-ubin{grid-template-columns:repeat(4,minmax(0,1fr))}
  .ld-ubin li{min-height:clamp(170px,27svh,250px);padding:26px}
  .ld-langkah{grid-template-columns:repeat(5,minmax(0,1fr))}
  .ld-langkah::before,.ld-langkah::after{content:'';position:absolute;top:33px;left:34px;width:80%;height:3px;border-radius:3px;background:#cfcdc7}
  .ld-langkah::after{background:var(--espresso);transform:scaleX(clamp(0,calc(var(--p,1)*1.6 - .1),1));transform-origin:0 0}
  .ld-nomor{position:relative;z-index:1}
  .ld-hp-isi{display:flex;gap:28px;align-items:center;width:auto}
  .ld-hp-teks{width:210px}
  .ld-hp-teks h3{font-size:27px}
}
/* HP: deret kartu digeser dengan jari, supaya bagiannya tetap selayar */
@media(max-width:639.98px){
  .ld-dek,.ld-ubin,.ld-langkah{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:78%;margin-inline:calc(var(--sisi)*-1);padding:4px var(--sisi) 30px;overflow-x:auto;scroll-snap-type:x mandatory;scroll-padding-inline:var(--sisi);scrollbar-width:none}
  :is(.ld-dek,.ld-ubin,.ld-langkah)::-webkit-scrollbar{display:none}
  :is(.ld-dek,.ld-ubin,.ld-langkah)>li{scroll-snap-align:start}
  .ld-ubin{grid-template-rows:repeat(2,auto)}
  .ld-langkah{grid-auto-columns:62%}
  .ld-layarnya{margin-inline:-10px;padding:4px}
}
/* panggung tertahan; syaratnya sama dengan PENTAS di gerak.tsx */
@media(min-width:1024px) and (min-height:600px) and (prefers-reduced-motion:no-preference){
  .ld-pentas{height:calc(var(--layar)*100svh)}
  .ld-geser{height:calc(100svh + var(--jarak,0px))}
  :is(.ld-pentas,.ld-geser)>.ld-tahan{position:sticky;top:0;height:100svh;min-height:0;overflow:clip}
  .ld-panggung>.ld-tahan{justify-content:flex-start;padding-top:80px}
  .ld-panggung .ld-demo{height:calc(100svh - 96px)}
  .ld-dek>li{--r:clamp(0,calc(var(--p,1)*1.6),1);transform:translateX(calc((1 - var(--r))*(1.5 - var(--i))*100%)) rotate(calc((1 - var(--r))*(var(--i) - 1.5)*6deg))}
  .ld-rel{overflow:hidden;scroll-snap-type:none}
  .ld-hp-judul{width:min(38vw,560px)}
  .ld-maju{display:block;height:3px;margin-inline:var(--sisi);border-radius:3px;background:#cfcdc7}
  .ld-maju i{display:block;height:100%;border-radius:3px;background:var(--espresso);transform:scaleX(var(--p,0));transform-origin:0 0}
  .ld-lembar{height:calc(100svh - 100px);will-change:transform}
  .ld-dek>li{will-change:transform}
}
@media(min-width:1024px) and (max-height:720px){
  .ld-layar,.ld-tahan{padding-block:80px 20px}
  .ld h2{font-size:clamp(32px,3.4vw,44px)}
  .ld-hp{min-width:150px;width:calc((100svh - 190px)*.462)}
  .ld-lebar .ld-hp{width:calc((100svh - 160px)*.462)}
  .ld-dek{margin-top:16px}.ld-dek>li{padding:16px 18px}.ld-dek>li>:first-child{zoom:.66}.ld-dek>li>h3{margin-top:10px}.ld-dek>li>ul{margin-top:12px;padding-top:12px;gap:7px;font-size:14px}
  .ld-lembar{padding:20px}
  .ld-peran li{min-height:36px;font-size:15px}
  .ld-peran .ld-centang{width:24px;height:24px}
  .ld-aturan{padding:16px 22px}.ld-aturan li,.ld-aturan p{min-height:35px}.ld-aturan .ld-geseran{height:28px}.ld-aturan>div{margin-top:10px;padding-top:0}.ld-aturan>div+ul{margin-top:0}
}
@media(min-height:740px) and (prefers-reduced-motion:no-preference),(min-width:1024px) and (min-height:600px) and (prefers-reduced-motion:no-preference){
  .ld-tumpuk{gap:30svh}
  .ld-lembar{position:sticky;top:80px;min-height:calc(100svh - 100px);transform:scale(calc(1 - var(--c)*.055))}
}
@media(prefers-reduced-motion:no-preference){
  @keyframes ld-baca{to{transform:scaleX(1)}}
  @keyframes ld-naik{from{opacity:0;transform:translateY(34px)}}
  @supports(animation-timeline:view()){
    .ld-baca{animation:ld-baca linear both;animation-timeline:scroll(root)}
    .ld-muncul{animation:ld-naik cubic-bezier(.16,1,.3,1) both;animation-timeline:view();animation-range:entry 0% entry 60%}
  }
}
@media(prefers-reduced-motion:reduce){.ld-tanya::details-content,.ld-menu,.ld-menu[data-buka=true],.ld-ubin li{transition:none}}
`;
