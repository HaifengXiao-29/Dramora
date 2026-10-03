import { ChevronDown } from "lucide-react";

import { Container } from "@/components/layout/container";
import { brand } from "@/lib/config/brand";
import { FREE_SIGNUP_CREDITS, formatCredits } from "@/lib/config/credits";

const FAQS = [
  {
    question: `What can I do with ${brand.productName} today?`,
    answer:
      "You can create an account and organize your short-drama productions as projects. The drama analyzer, story generator and episode scripts are in development and will be released in stages.",
  },
  {
    question: "Is it free to start?",
    answer:
      `Yes. Every account starts on the Free plan with ${formatCredits(FREE_SIGNUP_CREDITS)} welcome credits. Paid plans with monthly credit allowances are coming soon, and nothing is charged today.`,
  },
  {
    question: "Will this make my drama go viral?",
    answer:
      "No tool can promise that. The goal is to help you understand storytelling structure — hooks, conflict, twists and cliffhangers — and apply it to your own ideas. Results depend on your content and audience.",
  },
  {
    question: "Which platforms is it designed for?",
    answer:
      "Vertical, serialized short-form video — the kind of short dramas published on TikTok, YouTube Shorts and Instagram Reels.",
  },
  {
    question: "Do I need screenwriting experience?",
    answer:
      "No. The workflow is designed to give structure to creators at any level, while keeping you in control of the story.",
  },
];

export function Faq() {
  return (
    <section id="faq" aria-labelledby="faq-heading" className="scroll-mt-16 border-b">
      <Container className="grid gap-10 py-16 sm:py-20 lg:grid-cols-[1fr_2fr]">
        <div className="space-y-2">
          <h2 id="faq-heading" className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Frequently asked questions
          </h2>
          <p className="text-muted-foreground">Straight answers about where the product is today.</p>
        </div>
        <div className="divide-y rounded-xl border bg-card">
          {FAQS.map((faq) => (
            <details key={faq.question} className="group px-5">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 rounded-sm py-4 font-medium focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none [&::-webkit-details-marker]:hidden">
                {faq.question}
                <ChevronDown
                  className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180 motion-reduce:transition-none"
                  aria-hidden="true"
                />
              </summary>
              <p className="pb-4 text-sm leading-relaxed text-muted-foreground">{faq.answer}</p>
            </details>
          ))}
        </div>
      </Container>
    </section>
  );
}
