import React, { useCallback, useState, useEffect, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { advanceReveal, carryReveal, settleMarkdown, sliceSafely, splitSections, type RevealState } from '@/shared/services/liveMarkdown';

interface TypewriterProps {
  text: string;
  speed?: number;
  animate?: boolean;
  isStreaming?: boolean;
  /** Testo che arriva a blocchi: si mostra a velocità costante invece che a scatti. */
  smooth?: boolean;
  onComplete?: () => void;
}

/** Memorizzato: una sezione già conclusa non si rielabora mentre il testo continua. */
const Markdown = React.memo(({ text }: { text: string }) => (
  <ReactMarkdown
    // Tabelle; una tilde sola non barra il testo.
    remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
    components={{
      table: ({ children }) => (
        <div className="my-4 overflow-x-auto rounded-lg border border-neutral-200 dark:border-neutral-700">
          <table className="my-0! w-full text-left text-sm [&_td]:px-3 [&_td]:py-2 [&_td]:align-top [&_th]:bg-neutral-50 [&_th]:px-3 [&_th]:py-2 dark:[&_th]:bg-neutral-800">{children}</table>
        </div>
      ),
      hr: ({ ...props }) => (
        <hr 
          className="my-8 md:my-10 border-none h-px bg-neutral-200/80 dark:bg-neutral-800/80" 
          {...props} 
        />
      )
    }}
  >
    {text}
  </ReactMarkdown>
));
Markdown.displayName = 'Markdown';

/** Aggiornamenti al secondo del testo: oltre, si rifà il markdown senza che l'occhio lo noti. */
const REVEAL_FRAME_MS = 32;

const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

/** Parte del testo da mostrare adesso: avanza in modo continuo anche se il testo arriva a blocchi. */
const useSmoothText = (text: string, smooth: boolean, isStreaming: boolean, onDone: () => void): string => {
  const [shown, setShown] = useState(0);
  const textRef = useRef(text);
  const stateRef = useRef<RevealState>({ shown: 0, speed: 0 });

  useEffect(() => {
    stateRef.current.shown = carryReveal(stateRef.current.shown, textRef.current, text);
    textRef.current = text;
    if (!smooth) return;

    if (prefersReducedMotion()) stateRef.current.shown = text.length;
    let last = performance.now();
    let frame = 0;
    const step = (now: number) => {
      const elapsed = now - last;
      if (elapsed >= REVEAL_FRAME_MS || stateRef.current.shown >= text.length) {
        last = now;
        stateRef.current = advanceReveal(stateRef.current, text.length, elapsed / 1000, !isStreaming);
        setShown(Math.floor(stateRef.current.shown));
      }
      if (stateRef.current.shown < text.length) frame = requestAnimationFrame(step);
      else if (!isStreaming) onDone();
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [text, smooth, isStreaming, onDone]);

  if (!smooth || (shown >= text.length && !isStreaming)) return text;
  return settleMarkdown(sliceSafely(text, shown));
};

const TypewriterBase: React.FC<TypewriterProps> = ({ 
  text, 
  speed = 50, 
  animate = true,
  isStreaming = false,
  smooth = false,
  onComplete 
}) => {
  const [currentIndex, setCurrentIndex] = useState(animate ? 0 : text.length);

  const onCompleteRef = useRef(onComplete);
  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  const handleRevealed = useCallback(() => onCompleteRef.current?.(), []);
  const smoothText = useSmoothText(text, smooth, isStreaming, handleRevealed);
  const displayedText = animate ? text.slice(0, currentIndex) : smoothText;
  const sections = smooth ? splitSections(displayedText) : [displayedText];

  useEffect(() => {
    if (!animate) return;

    if (currentIndex < text.length) {
      const timeout = setTimeout(() => {
        const nextIndex = currentIndex + 1;
        setCurrentIndex(nextIndex);

        if (nextIndex >= text.length && !isStreaming) {
          onCompleteRef.current?.();
        }
      }, speed);

      return () => clearTimeout(timeout);
    }

    if (currentIndex >= text.length && text.length > 0 && !isStreaming) {
      const timer = setTimeout(() => {
        onCompleteRef.current?.();
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [currentIndex, text.length, speed, animate, isStreaming]);

  return (
    <div className="
      /* Layout base e tipografia */
      prose prose-sm md:prose-base max-w-none dark:prose-invert 
      text-neutral-800 dark:text-neutral-100
      antialiased font-normal tracking-tight
      
      /* Paragrafi e Line-height */
      prose-p:leading-relaxed prose-p:text-justify prose-p:my-3
      
      /* Titoli interni con accento ocra/ambra e serif elegante */
      prose-headings:font-serif prose-headings:tracking-tight 
      prose-headings:text-neutral-900 dark:prose-headings:text-neutral-50
      
      /* Grassetti: Risalto istituzionale per norme e intestazioni */
      prose-strong:font-semibold prose-strong:text-neutral-900 dark:prose-strong:text-white
      
      /* Elenchi Numerati / Liste generiche */
      prose-ol:pl-0 prose-ol:space-y-4 prose-ol:my-4
      prose-ul:list-disc prose-ul:pl-5 prose-ul:my-3
      prose-li:marker:text-[#e3a536] prose-li:my-1.5
      
      /* Citazioni / Blockquotes */
      prose-blockquote:border-l-2 prose-blockquote:border-[#e3a536] 
      prose-blockquote:bg-amber-50/40 dark:prose-blockquote:bg-neutral-800/20
      prose-blockquote:py-2.5 prose-blockquote:px-4 prose-blockquote:rounded-r-lg
      prose-blockquote:not-italic prose-blockquote:text-sm
    ">
      {sections.map((section, index) => <Markdown key={index} text={section} />)}
    </div>
  );
};

// onComplete è letto via ref, quindi può essere ignorato nel confronto: evita di rifare il parsing markdown a ogni render del padre
export const Typewriter = React.memo(
  TypewriterBase,
  (prev, next) =>
    prev.text === next.text &&
    prev.speed === next.speed &&
    prev.animate === next.animate &&
    prev.smooth === next.smooth &&
    prev.isStreaming === next.isStreaming
);
