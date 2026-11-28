'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ConsentController } from './controller';
import type { ConsentModel, ConsentState } from './state';

export interface ConsentBanner<T extends HTMLElement> {
  /**
   * What to draw:
   * - 'hidden': nothing.
   * - 'ask': the first-visit question (opt-in only): reject all, accept all, and a way to `choose`.
   * - 'choose': one switch per purpose (`choice`), with reject all, accept all and `save`.
   */
  view: 'hidden' | 'ask' | 'choose';
  /** The switches in the 'choose' view. */
  choice: ConsentState;
  setChoice: (update: (current: ConsentState) => ConsentState) => void;
  /** Put this on the banner's outer element (give it tabIndex={-1}): focus moves there when "Cookie settings" opens it. */
  cardRef: RefObject<T | null>;
  rejectAll: () => void;
  acceptAll: () => void;
  /** Answer with the switches as they stand. */
  save: () => void;
  /** From 'ask' to 'choose', every switch off. */
  choose: () => void;
  /** Leave 'choose' without answering: back to 'ask' if the question is still open. */
  close: () => void;
}

/**
 * The behaviour of a cookie banner, without its markup. The rules it keeps:
 *
 * - An opt-in site asks on the first visit; an opt-out site shows nothing
 *   until "Cookie settings" is pressed (controller.openSettings()).
 * - Nothing is pre-ticked in an opt-in site: the switches start off.
 * - Opened from "Cookie settings", the switches show what applies now, focus
 *   moves into the banner, Escape closes it and focus goes back to the link.
 * - The banner appears only after hydration (the cookie is read in the
 *   browser), and never for a visitor whose answer still counts.
 * - An answer given in another tab closes the question here too.
 *
 * What the markup must do: draw "reject all" and "accept all" as the same
 * control side by side, so no is exactly as easy as yes, and never block the
 * page behind the banner.
 */
export function useConsentBanner<T extends HTMLElement = HTMLDivElement>(consent: ConsentController, model: ConsentModel): ConsentBanner<T> {
  const cardRef = useRef<T | null>(null);
  // What had focus when "Cookie settings" was pressed, to hand it back on close.
  const opener = useRef<HTMLElement | null>(null);
  const [view, setView] = useState<'hidden' | 'ask' | 'choose'>('hidden');
  // Opened from "Cookie settings" rather than reached from the first-visit question.
  const [fromSettings, setFromSettings] = useState(false);
  const [choice, setChoiceState] = useState<ConsentState>({ analytics: false, marketing: false });

  useEffect(() => {
    // The controller applies every answer under the page's model (Global
    // Privacy Control in an opt-out one); the banner is what knows it.
    consent.setModel(model);
    if (!consent.stored() && model === 'opt-in') setView('ask');
  }, [consent, model]);

  useEffect(
    () =>
      consent.subscribeSettings(() => {
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        // The switches show what applies now: the answer, or the model's rule for no answer.
        setChoiceState(consent.effective(model));
        setFromSettings(true);
        setView('choose');
      }),
    [consent, model],
  );

  // A decision applied anywhere — here, another banner on the page, another
  // tab — answers the first-visit question and is what the switches show.
  useEffect(
    () =>
      consent.subscribe((state) => {
        setChoiceState(state);
        setView((current) => (current === 'ask' ? 'hidden' : current));
      }),
    [consent],
  );

  /** Put the banner away and hand focus back to "Cookie settings" if that opened it. */
  function dismiss(next: 'hidden' | 'ask') {
    setView(next);
    setFromSettings(false);
    opener.current?.focus();
    opener.current = null;
  }

  const close = () => dismiss(!consent.stored() && model === 'opt-in' ? 'ask' : 'hidden');

  function answer(state: ConsentState) {
    consent.answer(state, fromSettings ? 'settings' : 'banner');
    dismiss('hidden');
  }

  // Opened by hand: focus moves into the banner and Escape closes it.
  useEffect(() => {
    if (!fromSettings) return;
    cardRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `close` reads only refs and the cookie
  }, [fromSettings]);

  return {
    view,
    choice,
    setChoice: setChoiceState,
    cardRef,
    rejectAll: () => answer({ analytics: false, marketing: false }),
    acceptAll: () => answer({ analytics: true, marketing: true }),
    save: () => answer(choice),
    choose: () => {
      setChoiceState({ analytics: false, marketing: false });
      setView('choose');
    },
    close,
  };
}
