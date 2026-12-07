import React from 'react';

export const IdentityBackdrop: React.FC = () => {
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 -z-10 pointer-events-none overflow-hidden bg-slate-50 dark:bg-[#050B1C] transition-colors duration-300 no-print"
    >
      {/* NuEra Identity Ambient Color Mesh: Aqua Cyan, NuEra Teal, Royal Blue, Deep Indigo */}
      <div className="absolute -top-28 -left-24 h-[26rem] w-[26rem] sm:h-[36rem] sm:w-[36rem] rounded-full bg-[#00E5D4]/30 dark:bg-[#00E5D4]/18 blur-[95px] sm:blur-[125px]" />
      <div className="absolute -top-20 -right-24 h-[24rem] w-[24rem] sm:h-[34rem] sm:w-[34rem] rounded-full bg-[#2268FF]/25 dark:bg-[#2268FF]/22 blur-[100px] sm:blur-[130px]" />
      <div className="absolute top-[38%] left-[22%] h-[22rem] w-[22rem] sm:h-[32rem] sm:w-[32rem] rounded-full bg-[#007B8A]/20 dark:bg-[#007B8A]/20 blur-[105px] sm:blur-[140px]" />
      <div className="absolute -bottom-28 -right-16 h-[26rem] w-[26rem] sm:h-[38rem] sm:w-[38rem] rounded-full bg-[#1B0684]/20 dark:bg-[#1B0684]/35 blur-[110px] sm:blur-[145px]" />
      <div className="absolute -bottom-24 -left-16 h-[20rem] w-[20rem] sm:h-[30rem] sm:w-[30rem] rounded-full bg-[#00C4D4]/22 dark:bg-[#081C54]/45 blur-[95px] sm:blur-[130px]" />

      {/* Soft atmospheric diffusion veil to preserve crisp text contrast */}
      <div className="absolute inset-0 bg-white/35 dark:bg-slate-950/35 backdrop-blur-[2px]" />
    </div>
  );
};
