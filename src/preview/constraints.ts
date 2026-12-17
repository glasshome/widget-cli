import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { DEFAULT_EXAMPLE_TIME } from "@glasshome/widget-contract";
import { systemClock, withDeadline } from "@glasshome/widget-contract/clock";
import type { Browser, Page } from "playwright";
import { chromium } from "playwright";
import { widgetDistPaths } from "../build/vite/dist-layout";
import { nixLdLibraryPath } from "./nix-ld";

/**
 * Local rehearsal of the render worker's runtime constraints.
 *
 * The worker will execute attacker-controlled widget code on hub infra with no
 * consent gate, so the screenshot itself is a potential exfiltration channel: a
 * widget could fetch an internal endpoint and paint the response. Imposing the
 * same constraints on the local harness answers "can widgets even render like
 * this?" before any infrastructure exists.
 */

/** Hard wall-clock cap per render. A widget that hangs (camera waiting on a
    stream that will never arrive) must be killed, not allowed to stall the run. */
const RENDER_TIMEOUT_MS = 30_000;

export interface EgressLock {
  /**
   * Every non-local URL the page ATTEMPTED to reach. These were all blocked by
   * the DNS blackhole, so nothing actually left the machine — this records
   * intent, not leakage.
   *
   * A non-empty list is still a finding: it names what a widget needs from the
   * network and therefore what it must degrade gracefully without.
   */
  readonly attempts: string[];
}

/**
 * Chromium launch flags that blackhole DNS for everything except localhost.
 *
 * Enforcement lives at the browser, not in Playwright's request interception.
 * Registering any `page.route` makes Playwright intercept EVERY request and
 * round-trip it through Node — with multi-megabyte icon collections on the page
 * that is pathologically slow. Resolver rules cost nothing at runtime and are a
 * closer analogue of the container egress allowlist the worker will actually
 * rely on.
 */
const NO_EGRESS_ARGS = [
  "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
];

/** `CHROMIUM_PATH` points at a system Chromium where Playwright's own build is absent or cannot run. */
const launchLocked = () =>
  chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: NO_EGRESS_ARGS });

/**
 * Record (do not intercept) every non-local request the page attempts.
 *
 * Passive listeners, so no proxying overhead. The DNS blackhole above does the
 * blocking; this only answers "what did it try to reach?".
 */
export function watchEgress(page: Page, allowedOrigin: string): EgressLock {
  const attempts: string[] = [];

  const isLocal = (href: string): boolean =>
    href.startsWith(allowedOrigin) ||
    href.startsWith("data:") ||
    href.startsWith("blob:") ||
    href.startsWith("about:") ||
    href.startsWith("chrome-extension:");

  page.on("request", (req) => {
    const url = req.url();
    if (!isLocal(url)) attempts.push(url);
  });

  return { attempts };
}

/**
 * Hash the exact bytes about to be rendered.
 *
 * Rehearses the worker's verify-before-execute rule (S6c). In production the
 * hub pins a bundle's hash at publish time, but the author's presigned upload
 * URL stays valid for another 300s — so the object in storage can be swapped
 * after verification. The worker must therefore render the bytes the hub
 * pinned, not whatever a re-fetch returns. Locally this proves the plumbing:
 * hash both artifacts, and refuse to render if they don't match what was
 * recorded when the shot list was built.
 */
export function hashWidgetArtifacts(distDir: string, widget: string): string {
  const hash = createHash("sha256");
  const { js, css } = widgetDistPaths(distDir, widget);
  for (const file of [js, css]) {
    // CSS is optional — a widget that ships no stylesheet is legitimate.
    if (existsSync(file)) hash.update(readFileSync(file));
  }
  return hash.digest("hex");
}

/** The stage's own default instant; `pinDate` and the stage's demo house agree on it. */
const STAGE_TIME = new Date(DEFAULT_EXAMPLE_TIME);

/** A shot's instant: the author's --at, else the example's own, else the default. */
export function shotInstant(cliAt: Date | undefined, exampleAt: string | undefined): Date {
  return cliAt ?? (exampleAt ? new Date(exampleAt) : STAGE_TIME);
}

/** The page's `Date` reads `at`; timers and `performance` stay real, as in a home. */
export async function pinDate(page: Page, at: Date = STAGE_TIME): Promise<void> {
  await page.clock.setFixedTime(at);
}

export class WidgetCrash extends Error {}

/** Waits until the stage is ready or has reported why it will not be. */
export async function awaitStage(page: Page, timeout = 20_000): Promise<void> {
  await page.waitForFunction(
    () => {
      const d = document.documentElement.dataset;
      return Boolean(d.harnessReady || d.harnessCrash || d.harnessError || d.harnessStopped);
    },
    undefined,
    { timeout },
  );
  await assertNoCrash(page);
}

/** Throws when the stage recorded a crash, a refused page or a stopped widget. */
async function assertNoCrash(page: Page): Promise<void> {
  const d = await page.evaluate(() => {
    const { harnessCrash, harnessStopped, harnessError } = document.documentElement.dataset;
    return { harnessCrash, harnessStopped, harnessError };
  });
  if (d.harnessCrash) throw new WidgetCrash(`widget crashed: ${d.harnessCrash}`);
  if (d.harnessStopped) throw new WidgetCrash(`widget stopped: ${d.harnessStopped}`);
  if (d.harnessError) throw new WidgetCrash(`stage refused: ${d.harnessError}`);
}

/** Lets the page paint what a press changed. */
export async function settleFrames(page: Page, frames = 30): Promise<void> {
  await page.evaluate(
    (n) =>
      new Promise<void>((done) => {
        const step = (left: number) =>
          left === 0 ? done() : requestAnimationFrame(() => step(left - 1));
        step(n);
      }),
    frames,
  );
}

/** Reject if a render exceeds the cap, so a hang surfaces as a failure rather
    than a stalled run. */
export async function withRenderTimeout<T>(
  label: string,
  fn: () => Promise<T>,
  ms: number = RENDER_TIMEOUT_MS,
): Promise<T> {
  const result = await withDeadline(systemClock, fn(), ms);
  if (!result.ok) throw new Error(`render timeout after ${ms}ms: ${label}`);
  return result.value;
}

/** Apply the nix-ld library path exactly once. `nixLdLibraryPath()` prepends the
    existing value, so calling it per launch would grow the variable on every
    render until the child's environment blows past the exec limit (E2BIG). */
let nixLdApplied = false;
function applyNixLdOnce(): void {
  if (nixLdApplied) return;
  nixLdApplied = true;
  const nixLd = nixLdLibraryPath();
  if (nixLd) process.env.NIX_LD_LIBRARY_PATH = nixLd;
}

/** Launch one browser and hand out a fresh context (own cache and storage) per
    render. Enough isolation for the egress question, without paying a process
    launch per shot. */
/**
 * Force a browser dead without hanging. A render that times out abandons its
 * Playwright op but leaves the browser wedged: a graceful `browser.close()` on
 * it never returns, so the next shot's recycle hangs on it forever. Race the
 * graceful close against a short deadline, then SIGKILL the process outright.
 */
// A still shows the settled state: the theme zeroes transitions under reduced motion.
const CONTEXT_OPTIONS = { deviceScaleFactor: 2, reducedMotion: "reduce" } as const;

async function hardClose(browser: Browser): Promise<void> {
  // `process()` exists at runtime on a launched Chromium but is absent from the
  // base Browser type; narrow it here rather than at the call site.
  const proc = (
    browser as Browser & { process?: () => { kill: (s: string) => void } | null }
  ).process?.();
  await withDeadline(
    systemClock,
    browser.close().catch(() => {}),
    3_000,
  );
  proc?.kill("SIGKILL");
}

export interface SharedBrowser {
  newPage: () => Promise<Page>;
  /** Drop the current browser (hard) and start fresh. Call after any render
      failure: a timed-out render leaves the browser wedged, and reusing it
      cascades into a 30s timeout on every following shot. */
  recycle: () => Promise<void>;
}

export async function withSharedBrowser<T>(fn: (browser: SharedBrowser) => Promise<T>): Promise<T> {
  applyNixLdOnce();

  // Recycle the process every N pages. Each render pulls megabytes of icon data
  // into a fresh context, and a single long-lived browser degrades and
  // eventually wedges; recycling keeps cumulative state bounded.
  const PAGES_PER_BROWSER = 8;

  let browser = await launchLocked();
  let served = 0;

  const recycle = async (): Promise<void> => {
    await hardClose(browser);
    browser = await launchLocked();
    served = 0;
  };

  const newPage = async (): Promise<Page> => {
    // Recycle on the counter or a dead browser. A wedged-but-connected browser
    // is dropped explicitly by the caller via recycle() after a render failure.
    if (served >= PAGES_PER_BROWSER || !browser.isConnected()) {
      await recycle();
    }
    served++;
    try {
      const context = await browser.newContext(CONTEXT_OPTIONS);
      return await context.newPage();
    } catch {
      // Lost between the liveness check and the context: relaunch once so the
      // crash costs one render rather than the rest of the pass.
      await recycle();
      served = 1;
      const context = await browser.newContext(CONTEXT_OPTIONS);
      return context.newPage();
    }
  };

  try {
    return await fn({ newPage, recycle });
  } finally {
    await hardClose(browser);
  }
}

/**
 * Fresh browser process per render.
 *
 * The worker must not reuse a process across widgets — one widget's residue
 * (globals, caches, service workers) must never reach another's shot.
 */
export async function withFreshBrowser<T>(
  fn: (page: Page, browser: Browser) => Promise<T>,
): Promise<T> {
  // On NixOS the Playwright-downloaded Chromium can't find its system libs;
  // point nix-ld at them so the bundled browser launches unmodified.
  applyNixLdOnce();

  const browser = await launchLocked();
  try {
    const context = await browser.newContext(CONTEXT_OPTIONS);
    const page = await context.newPage();
    return await fn(page, browser);
  } finally {
    await browser.close();
  }
}
