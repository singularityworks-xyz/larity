import { ArrowRight, Moon, Sun } from "lucide-react";
import { type CSSProperties, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useTheme } from "../../components/theme-provider";
import { TitleBar } from "../../components/title-bar";
import { sizeAuthWindow } from "../../lib/window";
import { OnboardingPage } from "../onboarding/onboarding-page";
import {
  type Appearance,
  defaultAppearance,
  palettes,
  readAppearance,
  saveAppearance,
} from "./appearance";
import { AuthSteps } from "./auth-steps";
import { createEucalyptus } from "./eucalyptus";
import { LoginPage } from "./login-page";
import { RegisterPage } from "./register-page";
import "./auth.css";

const stops = [
  [0, 1],
  [20, 1],
  [30, 0.95],
  [39, 0.8],
  [46, 0.62],
  [54, 0.4],
  [62, 0.21],
  [74, 0.09],
  [88, 0.018],
  [100, 0],
] as const;
function fade(v: number) {
  const colors = stops.map(([y, alpha]) => {
    const multiplier = { 100: 14, 88: 3 }[y as number] ?? 1;
    const opacity = 1 - Math.min(1, v * multiplier) * (1 - alpha);
    return `rgba(0,0,0,${opacity}) ${y}%`;
  });
  return `linear-gradient(180deg,${colors.join(",")})`;
}

export function AuthLayout() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { setTheme } = useTheme();
  const intro = pathname === "/welcome";
  const [appearance, setAppearance] = useState(
    () => readAppearance()?.appearance ?? defaultAppearance
  );
  const [workspaceStep, setWorkspaceStep] = useState(false);
  const showingSetup =
    pathname === "/onboarding" || (pathname === "/register" && workspaceStep);
  const appearanceActive = useRef(showingSetup);
  const setupSize = useRef(showingSetup);
  const container = useRef<HTMLElement>(null);
  const renderer = useRef<ReturnType<typeof createEucalyptus> | null>(null);
  const progress = useRef(intro ? 0 : 1);
  const appearanceRef = useRef(appearance);
  const pulse = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      renderer.current?.setPaused(reduced.matches);
    };
    reduced.addEventListener("change", sync);
    const el = container.current;
    const scene = el?.querySelector<HTMLElement>(".scene");
    const glass = el?.querySelector<HTMLCanvasElement>(".begin canvas");
    if (!(scene && glass)) {
      return;
    }
    // Defer allocation until the mount survives React's development-only effect probe.
    const frame = requestAnimationFrame(() => {
      const engine = createEucalyptus(scene, glass, reduced.matches);
      renderer.current = engine;
      engine.setProgress(progress.current);
      if (appearanceActive.current) {
        engine.setAppearance(appearanceRef.current, false);
      }
    });
    sizeAuthWindow(progress.current, true, true, setupSize.current);
    return () => {
      cancelAnimationFrame(frame);
      renderer.current?.dispose();
      renderer.current = null;
      reduced.removeEventListener("change", sync);
    };
  }, []);
  useLayoutEffect(() => {
    const el = container.current;
    if (!el) {
      return;
    }
    const scene = el.querySelector<HTMLElement>(".scene");
    const shade = el.querySelector<HTMLElement>(".shade");
    const id = el.querySelector<HTMLElement>(".identity");
    const begin = el.querySelector<HTMLElement>(".begin");
    const login = el.querySelector<HTMLElement>(".forms");
    if (!(scene && shade && id && begin && login)) {
      return;
    }
    const from = progress.current,
      to = intro ? 0 : 1;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    const wait = to ? Math.max(0, 165 - (start - pulse.current)) : 0;
    let frame = 0;
    el.scrollTo(0, 0);
    const applyStyles = (v: number, complete: boolean) => {
      scene.style.height =
        v === 0 ? "100%" : `${460 - 136 * v + 38 * Math.sin(Math.PI * v)}px`;
      scene.style.maskImage = fade(v);
      shade.style.background =
        "radial-gradient(ellipse 65% 37% at 50% " +
        (49 - 16 * v) +
        "%,#062922df 0%,#0a352e99 34%,transparent 87%)";
      id.style.top = v === 0 ? "calc(50% - 93px)" : `${137 - 105 * v}px`;
      id.style.transform = `scale(${1 - 0.19 * v})`;
      begin.style.visibility = v > 0.4 ? "hidden" : "visible";
      begin.style.opacity = String(Math.max(0, 1 - v * 3));
      login.style.visibility = v < 0.1 ? "hidden" : "visible";
      login.style.opacity = String(Math.max(0, (v - 0.45) / 0.55));
      login.style.transform = `translateY(${(1 - v) * 120}px)`;
      login.inert = intro || !complete;
      begin.inert = !(intro && complete);
    };
    const animate = !reduced && from !== to;
    const tick = (now: number) => {
      const p = animate
        ? Math.max(0, Math.min(1, (now - start - wait) / 780))
        : 1;
      const v = from + (to - from) * (1 - (1 - p) ** 3);
      if (progress.current !== v) {
        sizeAuthWindow(v, false, p === 1, setupSize.current);
      }
      progress.current = v;
      renderer.current?.setProgress(v);
      applyStyles(v, p === 1);
      frame = p < 1 ? requestAnimationFrame(tick) : 0;
    };
    tick(start);
    return () => cancelAnimationFrame(frame);
  }, [intro]);

  useLayoutEffect(() => {
    if (pathname !== "/register" && workspaceStep) {
      setWorkspaceStep(false);
    }
  }, [pathname, workspaceStep]);

  useLayoutEffect(() => {
    appearanceActive.current = showingSetup;
    renderer.current?.setAppearance(
      showingSetup ? appearanceRef.current : defaultAppearance,
      false
    );
  }, [showingSetup]);

  useLayoutEffect(() => {
    if (setupSize.current !== showingSetup) {
      setupSize.current = showingSetup;
      if (progress.current === 1 && !intro) {
        sizeAuthWindow(1, false, true, showingSetup);
      }
    }
  }, [intro, showingSetup]);

  function changeAppearance(patch: Partial<Appearance>, boost = false) {
    const value = { ...appearanceRef.current, ...patch };
    appearanceRef.current = value;
    appearanceActive.current = true;
    setAppearance(value);
    renderer.current?.setAppearance(value, boost);
  }
  function openWorkspace() {
    const engine = renderer.current;
    const selected = appearanceRef.current;
    engine?.setAppearance(selected, false);
    let still: string | undefined;
    try {
      still = engine?.capture();
    } catch {
      // The dashboard has a static fallback when capture is unavailable.
    }
    saveAppearance(selected, still);
    setTheme(selected.mode);
    navigate("/home", { replace: true, state: { appearanceHandoff: true } });
  }

  let step = 0;
  let content = intro ? null : <LoginPage />;
  if (pathname === "/register") {
    step = 1;
    content = <RegisterPage onWorkspaceStep={setWorkspaceStep} />;
  } else if (pathname === "/onboarding") {
    step = 2;
    content = (
      <OnboardingPage
        appearance={appearance}
        onAppearance={changeAppearance}
        onComplete={openWorkspace}
      />
    );
  }

  return (
    <div
      className="auth-shell"
      data-appearance={showingSetup ? appearance.mode : undefined}
      data-intro={intro || undefined}
      style={
        {
          "--appearance-strength": appearance.gradient / 100,
          "--appearance-logo":
            appearance.mode === "dark" || appearance.gradient >= 42
              ? "#fffff6"
              : "#17211e",
          "--appearance-accent": `#${palettes[appearance.palette][4]}`,
          "--appearance-highlight": `#${palettes[appearance.palette][1]}`,
        } as CSSProperties
      }
    >
      <TitleBar portrait>
        {showingSetup && (
          <fieldset aria-label="Color mode" className="appearance-modes">
            <button
              aria-label="Light mode"
              aria-pressed={appearance.mode === "light"}
              onClick={() => changeAppearance({ mode: "light" }, true)}
              type="button"
            >
              <Sun size={14} />
            </button>
            <button
              aria-label="Dark mode"
              aria-pressed={appearance.mode === "dark"}
              onClick={() => changeAppearance({ mode: "dark" }, true)}
              type="button"
            >
              <Moon size={14} />
            </button>
          </fieldset>
        )}
      </TitleBar>
      <main ref={container}>
        <div aria-hidden="true" className="scene">
          <div className="shade" />
        </div>
        <div className="identity">
          <svg
            aria-hidden="true"
            fill="none"
            height="33"
            viewBox="0 0 36 33"
            width="36"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path
              d="M13 7C13 8.10457 13.8954 9 15 9H25C26.1046 9 27 9.89543 27 11V15C27 16.1046 27.8954 17 29 17H34C35.1046 17 36 17.8954 36 19V30C36 31.6569 34.6569 33 33 33H3C1.34315 33 4.83199e-08 31.6569 0 30V3C0 1.34315 1.34315 4.83191e-08 3 0H11C12.1046 0 13 0.895431 13 2V7Z"
              fill="#fffff6"
            />
            <rect fill="#153e35" height="24" rx="1" width="5" x="4" y="5" />
            <rect
              fill="#153e35"
              height="26"
              rx="1"
              transform="rotate(-90 5 29)"
              width="5"
              x="5"
              y="29"
            />
            <rect fill="#153e35" height="5" rx="1" width="4" x="27" y="22" />
            <rect fill="#153e35" height="4" width="3" x="13" y="13" />
            <rect fill="#153e35" height="4" width="3" x="20" y="13" />
          </svg>
          <h1>Larity</h1>
          <p>Work, with memory.</p>
        </div>
        <button
          className="begin"
          onClick={() => {
            renderer.current?.ripple();
            pulse.current = performance.now();
            navigate("/login");
          }}
          onPointerLeave={(e) =>
            e.currentTarget.style.removeProperty("--shine")
          }
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            e.currentTarget.style.setProperty(
              "--shine",
              `${(100 * (e.clientX - box.left)) / box.width}%`
            );
          }}
          type="button"
        >
          <canvas />
          Begin <ArrowRight size={16} />
        </button>
        <div className="forms">
          <AuthSteps
            login={pathname === "/login"}
            step={step}
            vertical={pathname === "/onboarding"}
          >
            {content}
          </AuthSteps>
        </div>
      </main>
    </div>
  );
}
