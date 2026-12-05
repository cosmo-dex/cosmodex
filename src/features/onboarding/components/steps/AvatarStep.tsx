import Image from 'next/image';
import { motion } from 'motion/react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { OnboardingData } from '../../types/onboarding';
import { AVATARS } from '../../theme/constants';

interface AvatarStepProps {
  data: OnboardingData;
  onNext: () => void;
  onBack: () => void;
  updateData: (data: Partial<OnboardingData>) => void;
}

export default function AvatarStep({ data, onNext, onBack, updateData }: AvatarStepProps) {
  const handleNext = () => {
    if (data.avatarId) {
      onNext();
    }
  };

  return (
    <div className="cosmo-glass relative p-5 pt-14 sm:p-12 w-full max-w-2xl mx-auto">
      <button onClick={onBack} className="absolute left-5 top-5 sm:left-6 sm:top-6 p-1.5 -m-1.5 text-white/50 hover:text-white transition-colors cursor-pointer" aria-label="Go back">
        <ArrowLeft size={20} />
      </button>

      <div className="text-center mb-6 sm:mb-10 mt-2">
        <h1 className="text-2xl font-display font-bold mb-2">Select Hologram</h1>
        <p className="text-cosmo-text-muted text-sm">Choose your visual representation.</p>
      </div>

      <div className="flex flex-wrap justify-center gap-3 sm:gap-6 mb-8 sm:mb-10">
        {AVATARS.map((avatar, i) => {
          const isSelected = data.avatarId === avatar.id;
          return (
            <motion.button
              key={avatar.id}
              initial={{ scale: 0, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ delay: i * 0.1, type: "spring" }}
              onClick={() => updateData({ avatarId: avatar.id })}
              className={`relative group rounded-2xl p-1 transition-all duration-300 ${
                isSelected ? 'scale-110 shadow-[0_0_30px_rgba(232,115,195,0.6)] z-10' : 'hover:scale-105 hover:shadow-[0_0_20px_rgba(217,95,209,0.3)] hover:-translate-y-1'
              }`}
            >
              <div className={`absolute inset-0 rounded-2xl bg-white transition-opacity ${isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-20'}`} />
              <div className={`relative w-16 h-16 sm:w-24 sm:h-24 rounded-xl ${avatar.cls} flex items-center justify-center p-1 overflow-hidden`}>
                <div className="relative w-full h-full rounded-lg overflow-hidden flex items-center justify-center">
                  <Image
                    src={avatar.image}
                    alt={avatar.name}
                    width={96}
                    height={96}
                    sizes="(max-width: 640px) 80px, 96px"
                    priority
                    className="w-full h-full object-cover"
                  />
                </div>
              </div>
              <div className={`mt-3 text-xs font-mono font-medium tracking-wide text-center transition-colors ${isSelected ? 'text-[#E873C3] drop-shadow-[0_0_8px_rgba(232,115,195,0.5)] font-bold' : 'text-white/70'}`}>
                {avatar.name}
              </div>
            </motion.button>
          )
        })}
      </div>

      <button
        onClick={handleNext}
        disabled={!data.avatarId}
        className="cosmo-btn-primary w-full max-w-xs mx-auto py-4 text-base"
      >
        Lock Appearance <ArrowRight size={18} />
      </button>
    </div>
  );
}
