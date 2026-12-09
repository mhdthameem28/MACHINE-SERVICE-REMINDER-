import React from 'react';

interface CompanyLogoProps {
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<CompanyLogoProps['size']>, string> = {
  sm: 'w-10 h-8 rounded-lg',
  md: 'w-14 h-10 rounded-xl',
  lg: 'w-20 h-14 rounded-2xl',
};

export const CompanyLogo: React.FC<CompanyLogoProps> = ({
  size = 'sm',
  className = '',
}) => {
  return (
    <div
      className={`relative overflow-hidden bg-white border border-slate-200/80 shadow-sm shrink-0 flex items-center justify-center ${SIZE_CLASSES[size]} ${className}`}
    >
      <img
        src="/assets/aistudio/image_6b734c05.png"
        alt="Abone Company Logo"
        decoding="async"
        className="w-full h-full object-cover object-center scale-[1.16] select-none pointer-events-none"
      />
    </div>
  );
};
