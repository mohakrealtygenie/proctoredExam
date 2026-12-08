import { CheckIcon } from "../icons";
import { cx } from "../ui";

const STEPS = ["Rules", "System check", "Exam"] as const;

/** Where the candidate is in the pre-exam flow: Rules → System check → Exam. */
export function ExamSteps({ current }: { current: 1 | 2 | 3 }) {
  return (
    <ol className="flex items-center gap-2 text-[13px]" aria-label="Exam steps">
      {STEPS.map((label, i) => {
        const n = i + 1;
        const done = n < current;
        const active = n === current;
        return (
          <li key={label} className="flex items-center gap-2" aria-current={active ? "step" : undefined}>
            {i > 0 && <span aria-hidden className={cx("h-px w-5 sm:w-8", done || active ? "bg-foreground/25" : "bg-line-strong")} />}
            <span
              className={cx(
                "flex size-[22px] shrink-0 items-center justify-center rounded-full text-[12px] font-semibold tabular-nums",
                done && "bg-foreground text-white",
                active && "bg-accent text-white",
                !done && !active && "bg-surface-3 text-muted",
              )}
            >
              {done ? <CheckIcon size={13} strokeWidth={2.8} /> : n}
            </span>
            <span className={cx("whitespace-nowrap", active ? "font-medium text-foreground" : "hidden text-muted sm:inline")}>{label}</span>
          </li>
        );
      })}
    </ol>
  );
}
