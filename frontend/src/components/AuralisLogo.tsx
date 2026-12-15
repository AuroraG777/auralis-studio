interface Props {
  size?: "sm" | "md" | "lg";
}

export function AuralisLogo({ size = "md" }: Props) {
  const iconCls = size === "lg" ? "w-11 h-11" : size === "sm" ? "w-8 h-8" : "w-9 h-9";
  const titleCls = size === "lg" ? "text-2xl" : size === "sm" ? "text-lg" : "text-xl";
  const subCls = size === "lg" ? "text-[11px] tracking-[0.38em]" : "text-[9px] tracking-[0.34em]";

  return (
    <div className="flex items-center gap-3 select-none">
      <div className="relative flex items-center justify-center">
        <div className="absolute inset-0 bg-violet-500/30 blur-lg rounded-full pointer-events-none" />
        <svg className={`${iconCls} relative`} viewBox="0 0 64 64" fill="none">
          <defs>
            <linearGradient id="auralisWave" x1="6" y1="32" x2="58" y2="32" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#DDD6FE" />
              <stop offset="50%" stopColor="#8B5CF6" />
              <stop offset="100%" stopColor="#C4B5FD" />
            </linearGradient>
            <linearGradient id="auralisSilver" x1="32" y1="10" x2="32" y2="54" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#FFFFFF" />
              <stop offset="100%" stopColor="#D4D4D8" />
            </linearGradient>
          </defs>
          <path d="M6 35 C14 19, 21 19, 27 33 C33 47, 40 47, 46 31 C50 23, 54 26, 58 33" stroke="url(#auralisWave)" strokeWidth="2.6" strokeLinecap="round" />
          <path d="M9 39 C16 26, 23 26, 29 37 C35 48, 41 44, 47 34 C51 28, 55 30, 58 35" stroke="#A78BFA" strokeWidth="1.5" strokeLinecap="round" opacity="0.65" />
          <path d="M17 51 L32 13 L47 51" stroke="url(#auralisSilver)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M23.5 51 L32 28 L40.5 51" stroke="url(#auralisSilver)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" opacity="0.7" />
        </svg>
      </div>
      <div className="flex flex-col leading-none">
        <span
          className={`${titleCls} text-white font-normal tracking-tight`}
          style={{ fontFamily: "'Playfair Display', Georgia, serif" }}
        >
          Auralis
        </span>
        <span className={`${subCls} text-violet-300/80 font-light uppercase mt-0.5 pl-0.5`}>
          STUDIO
        </span>
      </div>
    </div>
  );
}
