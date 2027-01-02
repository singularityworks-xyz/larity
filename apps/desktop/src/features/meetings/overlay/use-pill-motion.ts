import {
  animate,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from "motion/react";
import { useLayoutEffect } from "react";
import { fit } from "./window";

export function usePillMotion(expanded: boolean, hidden: boolean) {
  const reduced = useReducedMotion();
  // One interruptible spring keeps the caps, label and waveform in phase.
  const progress = useMotionValue(0);
  const width = useTransform(progress, [0, 1, 1.08], [96, 246, 258]);
  const height = useTransform(progress, [0, 0.7, 1], [38, 41, 42]);
  const opacity = useTransform(progress, [0.69, 0.96], [0, 1]);
  const y = useTransform(progress, [0.66, 1, 1.08], [4, 0, -0.5]);
  const scale = useTransform(progress, [0.66, 1, 1.08], [0.95, 1, 1.008]);

  const buttonOpacity = useTransform(progress, [0.42, 0.87], [0, 1]);
  const buttonScale = useTransform(progress, [0.3, 1, 1.08], [0.6, 1, 1.02]);
  const left = useTransform(progress, [0.3, 1], [24, 0]);
  const right = useTransform(progress, [0.3, 1], [-24, 0]);

  useLayoutEffect(() => {
    if (hidden) {
      progress.jump(0);
      fit(0);
      return;
    }
    if (!expanded) {
      const compact = () => fit(44, false);
      if (reduced || (progress.get() === 0 && !progress.isAnimating())) {
        progress.jump(0);
        compact();
        return;
      }
      // Critical damping prevents a second bounce just before the window contracts.
      let frame = 0;
      const collapse = animate(progress, 0, {
        type: "spring",
        stiffness: 455,
        damping: 43,
        restDelta: 0.001,
        restSpeed: 0.03,
        onComplete: () => {
          // Give the webview a paint at its final width before resizing its host.
          frame = requestAnimationFrame(compact);
        },
      });
      return () => {
        cancelAnimationFrame(frame);
        collapse.stop();
      };
    }
    // Reserve the overshoot in the native surface before starting the spring.
    const reveal = () => {
      if (window.innerWidth <= 96) {
        return;
      }
      window.removeEventListener("resize", reveal);
      if (reduced) {
        progress.jump(1);
      } else {
        animate(progress, 1, {
          type: "spring",
          stiffness: 455,
          damping: 31,
          restDelta: 0.001,
          restSpeed: 0.03,
        });
      }
    };
    window.addEventListener("resize", reveal);
    fit(44, true);
    reveal();
    return () => {
      window.removeEventListener("resize", reveal);
      progress.stop();
    };
  }, [expanded, hidden, progress, reduced]);
  return {
    left: { opacity: buttonOpacity, scale: buttonScale, x: left },
    right: { opacity: buttonOpacity, scale: buttonScale, x: right },
    capsule: { width, height },
    label: { opacity, y, scale },
    reduced,
  };
}
