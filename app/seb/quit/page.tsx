import type { Metadata } from "next";

export const metadata: Metadata = { title: "Exam finished" };

/** Safe Exam Browser closes itself when it reaches this address (its quit link). */
export default function SebQuitPage() {
  return (
    <main className="flex flex-1 items-center justify-center px-4 py-24 text-center">
      <div>
        <h1 className="text-title">You can close Safe Exam Browser</h1>
        <p className="mt-2 text-[15px] text-muted">Your exam has ended.</p>
      </div>
    </main>
  );
}
