import { useReducedMotion, useSpring, useTransform } from "motion/react";
import { useLayoutEffect } from "react";
import { fit } from "./window";

export function usePillMotion(expanded: boolean) {
  const reduced = useReducedMotion();
  // One interruptible spring keeps the caps, label and waveform in phase.
  const progress = useSpring(0, {
    stiffness: 680,
    damping: 35,
    mass: 1,
    restDelta: 0.001,
    restSpeed: 0.03,
  });
  const width = useTransform(progress, [-0.07, 0, 1, 1.08], [88, 96, 246, 258]);
  const height = useTransform(progress, [0, 0.7, 1], [38, 41, 42]);
  const opacity = useTransform(progress, [0.69, 0.96], [0, 1]);
  const y = useTransform(progress, [0.66, 1, 1.08], [4, 0, -0.5]);
  const scale = useTransform(progress, [0.66, 1, 1.08], [0.95, 1, 1.008]);

  useLayoutEffect(() => {
    if (!expanded) {
      const compact = () => fit(44, false);
      if (reduced || (progress.get() === 0 && !progress.isAnimating())) {
        progress.jump(0);
        compact();
        return;
      }
      const release = progress.on("animationComplete", compact);
      progress.set(0);
      return release;
    }
    // Reserve the overshoot in the native surface before starting the spring.
    const reveal = () => {
      if (window.innerWidth < 257) {
        return;
      }
      window.removeEventListener("resize", reveal);
      if (reduced) {
        progress.jump(1);
      } else {
        progress.set(1);
      }
    };
    window.addEventListener("resize", reveal);
    fit(44, true);
    reveal();
    return () => window.removeEventListener("resize", reveal);
  }, [expanded, progress, reduced]);
  return { capsule: { width, height }, label: { opacity, y, scale }, reduced };
}
