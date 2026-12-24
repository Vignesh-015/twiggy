export const CUISINE_PHOTOS = [
  { key: 'biryani', label: 'Biryani', src: '/food/biryani.jpg', emoji: '🍲' },
  { key: 'south-indian', label: 'South Indian', src: '/food/south-indian.jpg', emoji: '🥞' },
  { key: 'north-indian', label: 'North Indian', src: '/food/north-indian.jpg', emoji: '🍛' },
  { key: 'chinese', label: 'Chinese', src: '/food/chinese.jpg', emoji: '🍜' },
  { key: 'street-food', label: 'Street Food', src: '/food/street-food.jpg', emoji: '🌮' },
  { key: 'healthy', label: 'Healthy', src: '/food/healthy.jpg', emoji: '🥗' },
  { key: 'seafood', label: 'Seafood', src: '/food/seafood.jpg', emoji: '🦐' },
  { key: 'desserts', label: 'Desserts', src: '/food/dessert.jpg', emoji: '🍰' },
] as const;

export function AmbientBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="fixed inset-0 -z-10 overflow-hidden pointer-events-none select-none"
    >
      {/* Subtle drifting local cuisine polaroids at very low opacity */}
      <img
        src="/food/biryani.jpg"
        alt=""
        loading="lazy"
        decoding="async"
        className="hidden md:block twiggy-float-a absolute -left-10 top-20 w-44 h-44 object-cover rounded-3xl opacity-[0.14] shadow-lg ring-4 ring-white/40"
      />
      <img
        src="/food/south-indian.jpg"
        alt=""
        loading="lazy"
        decoding="async"
        className="hidden md:block twiggy-float-b absolute right-[-2.5rem] top-16 w-48 h-48 object-cover rounded-3xl opacity-[0.14] shadow-lg ring-4 ring-white/40"
      />
      <img
        src="/food/street-food.jpg"
        alt=""
        loading="lazy"
        decoding="async"
        className="hidden lg:block twiggy-float-b absolute left-10 bottom-10 w-40 h-40 object-cover rounded-3xl opacity-[0.12] shadow-lg ring-4 ring-white/40"
      />
      <img
        src="/food/dessert.jpg"
        alt=""
        loading="lazy"
        decoding="async"
        className="hidden lg:block twiggy-float-a absolute right-14 bottom-12 w-44 h-44 object-cover rounded-3xl opacity-[0.12] shadow-lg ring-4 ring-white/40"
      />

      {/* Gentle food emojis for mobile + depth */}
      <span className="twiggy-float-a absolute left-[8%] top-[14%] text-3xl opacity-20">🍛</span>
      <span className="twiggy-float-b absolute right-[12%] top-[28%] text-3xl opacity-20">🍜</span>
      <span className="twiggy-float-a absolute left-[18%] bottom-[20%] text-2xl opacity-15">🥗</span>
      <span className="twiggy-float-b absolute right-[20%] bottom-[16%] text-3xl opacity-20">🍰</span>
    </div>
  );
}

