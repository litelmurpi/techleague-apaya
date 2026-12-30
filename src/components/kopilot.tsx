// Logo Kopilot (Roast Relay). Bentuk, sudut, dan proporsinya sama dengan berkas aslinya; hanya warnanya yang mengikuti latar.
// Hanya dua warna: Espresso #251C18 dan Cream #F7F2E8. Di bawah lebar 120 px pakai simbol atau ikon.

const BIJI = "M32 117C32 76 74 46 128 46C172 46 208 67 220 97H165L147 79H109Q97 79 97 91Q97 103 109 103H137L154 120H223V124C223 166 181 196 127 196C78 196 39 170 33 137H92L110 155H149Q161 155 161 143Q161 131 149 131H120L103 114H32Z";
const HURUF = [
  "M1 0H9V17L25 0H35L18 19L36 40H26L9 21V40H1Z",
  "M54 10C64 10 71 16 71 25.5S64 41 54 41S37 35 37 25.5S44 10 54 10ZM54 17C49 17 45 20 45 25.5S49 34 54 34S63 31 63 25.5S59 17 54 17Z",
  "M76 10H84V14C87 11 91 10 95 10C104 10 110 16 110 25.5S104 41 95 41C90 41 87 39 84 37V51H76ZM93 17C88 17 84 20 84 25.5S88 34 93 34S102 31 102 25.5S98 17 93 17Z",
  "M116 11H124V40H116ZM116 1H124L122 7H114Z",
  "M132 0H140V40H132Z",
  "M162 10C172 10 179 16 179 25.5S172 41 162 41S145 35 145 25.5S152 10 162 10ZM162 17C157 17 153 20 153 25.5S157 34 162 34S171 31 171 25.5S167 17 162 17Z",
  "M187 6L195 2V11H207L202 18H195V29C195 34 199 35 204 33V40C193 43 187 39 187 30V18H182V11H187Z",
];
const Biji = () => <path d={BIJI} transform="translate(4.65 0) rotate(-36 128 128)" />;

/** Simbol saja, mengikuti warna teks. */
export const SimbolKopilot = ({ className = "" }: { className?: string }) => <svg viewBox="28 22.5 200 200" className={className} fill="currentColor" aria-hidden="true"><Biji /></svg>;

/** Ikon aplikasi: Cream di atas Espresso. */
export const IkonKopilot = ({ className = "" }: { className?: string }) => (
  <svg viewBox="0 0 256 256" className={className} aria-hidden="true"><rect width="256" height="256" rx="57" fill="#251C18" /><g fill="#F7F2E8" transform="translate(33.28 33.28) scale(.74)"><Biji /></g></svg>
);

/** Logo lengkap, mengikuti warna teks. Atur tingginya saja; lebarnya mengikuti. */
export const LogoKopilot = ({ className = "" }: { className?: string }) => (
  <svg viewBox="26 26 628 136" className={className} fill="currentColor" role="img" aria-label="Kopilot"><g transform="scale(.75)"><Biji /></g><g transform="translate(205 50) scale(2.16)" fillRule="evenodd">{HURUF.map((d) => <path key={d} d={d} />)}</g></svg>
);
