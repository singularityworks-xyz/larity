export type Deferral = "closed" | "overflow" | "expired" | "preempted";

interface JobOptions {
  deadline?: number;
  onDeferred?: (reason: Deferral) => void;
  priority?: "correction" | "risk";
}

interface Job extends JobOptions {
  run: (release: () => void) => Promise<void>;
}

interface SessionQueue {
  active: number;
  idle: Array<() => void>;
  outstanding: number;
  pending: Job[];
}

export class LiveEvaluationScheduler {
  private readonly sessions = new Map<string, SessionQueue>();
  private readonly concurrency: number;
  private readonly maxPending: number;

  constructor(concurrency: number, maxPending = 16) {
    this.concurrency = Math.max(1, Math.floor(concurrency));
    this.maxPending = Math.max(1, Math.floor(maxPending));
  }

  enqueue(
    sessionId: string,
    run: Job["run"],
    options: JobOptions = {}
  ): boolean {
    let queue = this.sessions.get(sessionId);
    if (!queue) {
      queue = { active: 0, outstanding: 0, pending: [], idle: [] };
      this.sessions.set(sessionId, queue);
    }
    if (queue.pending.length >= this.maxPending) {
      let index = queue.pending.findIndex(
        (job) => !job.priority && job.onDeferred
      );
      if (index === -1 && options.priority === "correction") {
        index = queue.pending.findIndex(
          (job) => job.priority === "risk" && job.onDeferred
        );
      }
      if (index === -1 || !options.onDeferred) {
        return false;
      }
      queue.pending.splice(index, 1)[0]?.onDeferred?.("overflow");
    }
    queue.pending.push({ run, ...options });
    this.pump(sessionId, queue);
    return true;
  }

  waitForIdle(sessionId: string): Promise<void> {
    const queue = this.sessions.get(sessionId);
    return queue && (queue.outstanding || queue.pending.length)
      ? new Promise((resolve) => queue.idle.push(resolve))
      : Promise.resolve();
  }

  closeSession(sessionId: string): void {
    const queue = this.sessions.get(sessionId);
    if (queue) {
      this.sessions.delete(sessionId);
      for (const job of queue.pending.splice(0)) {
        job.onDeferred?.("closed");
      }
      this.finish(sessionId, queue);
    }
  }

  closeAll(): void {
    for (const sessionId of this.sessions.keys()) {
      this.closeSession(sessionId);
    }
  }

  private finish(sessionId: string, queue: SessionQueue) {
    if (queue.outstanding || queue.pending.length) {
      return;
    }
    for (const resolve of queue.idle.splice(0)) {
      resolve();
    }
    if (this.sessions.get(sessionId) === queue) {
      this.sessions.delete(sessionId);
    }
  }

  private pump(sessionId: string, queue: SessionQueue): void {
    while (
      this.sessions.get(sessionId) === queue &&
      queue.active < this.concurrency &&
      // A hung extraction or ordered commit cannot retain an unlimited
      // number of otherwise completed decisions.
      queue.outstanding < this.concurrency + 16 &&
      queue.pending.length
    ) {
      const job = queue.pending.shift();
      if (!job) {
        break;
      }
      if (
        job.deadline !== undefined &&
        job.deadline <= performance.now() &&
        job.onDeferred
      ) {
        job.onDeferred("expired");
        continue;
      }
      queue.active += 1;
      queue.outstanding += 1;
      this.start(sessionId, queue, job);
    }
    this.finish(sessionId, queue);
  }

  private start(sessionId: string, queue: SessionQueue, job: Job) {
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        queue.active--;
        this.pump(sessionId, queue);
      }
    };
    Promise.resolve()
      .then(() => {
        if (this.sessions.get(sessionId) !== queue) {
          job.onDeferred?.("closed");
          return;
        }
        // The entire burst can arrive between reserving and starting a slot.
        // Yield ordinary, recoverable work before dispatch, never in flight.
        if (
          job.deadline !== undefined &&
          !job.priority &&
          job.onDeferred &&
          queue.pending.some((item) => item.priority)
        ) {
          job.onDeferred("preempted");
          release();
          return;
        }
        return job.run(release);
      })
      .catch(() => undefined)
      .finally(() => {
        queue.outstanding--;
        if (released) {
          this.pump(sessionId, queue);
        } else {
          release();
        }
      });
  }
}
