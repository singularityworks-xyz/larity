import {
  AnimatePresence,
  motion,
  useIsPresent,
  useReducedMotion,
} from "motion/react";
import { type ReactNode, useLayoutEffect, useRef } from "react";

function Step({
  children,
  login,
  enter,
  vertical,
}: {
  children: ReactNode;
  login: boolean;
  enter: number;
  vertical: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const present = useIsPresent();
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      return;
    }
    el.closest("main")?.scrollTo(0, 0);
    if (!enter || reduced) {
      return;
    }
    if (vertical) {
      const animation = el.animate(
        [
          { opacity: 0, transform: "translateY(7px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 270, delay: 90, easing: "ease-out", fill: "backwards" }
      );
      return () => animation.cancel();
    }
    const items = el.querySelectorAll<HTMLElement>(
      ":scope > :not(form,.back), :scope > form > *"
    );
    const animations = Array.from(items, (node, i) =>
      node.animate(
        [
          { opacity: 0, transform: `translateX(${enter * 62}px)` },
          { opacity: 1, transform: "translateX(0)" },
        ],
        {
          duration: 390,
          delay: 130 + 14 * i,
          easing: "cubic-bezier(.18,.82,.21,1)",
          fill: "backwards",
        }
      )
    );
    return () => {
      for (const a of animations) {
        a.cancel();
      }
    };
  }, [enter, reduced, vertical]);
  return (
    <motion.div
      className="login"
      data-page={login ? "login" : undefined}
      exit="leave"
      inert={!present}
      ref={ref}
      variants={{
        leave: (direction: number) => ({
          opacity: 0,
          x: reduced || vertical ? 0 : -62 * direction,
          y: reduced || !vertical ? 0 : -5,
          transition: { duration: reduced ? 0 : 0.205, ease: [0.4, 0, 0.6, 1] },
        }),
      }}
    >
      {children}
    </motion.div>
  );
}

export function AuthSteps({
  children,
  step,
  login = false,
  vertical = false,
}: {
  children: ReactNode;
  step: number;
  login?: boolean;
  vertical?: boolean;
}) {
  const last = useRef(step);
  const direction = useRef(0);
  if (last.current !== step) {
    direction.current = Math.sign(step - last.current);
    last.current = step;
  }
  return (
    <div className="auth-steps">
      <AnimatePresence custom={direction.current} initial={false}>
        <Step
          enter={direction.current}
          key={step}
          login={login}
          vertical={vertical}
        >
          {children}
        </Step>
      </AnimatePresence>
    </div>
  );
}
