// Shared state for raise hand and reactions (see CallSignals.tsx), in its own
// file so the coach's People panel can read who has a hand up.
import { createContext, useContext } from "react";

export type Floating = { id: number; emoji: string; name: string };

export type Signals = {
  hands: Map<string, string>; // identity → name, in raise order
  myHandUp: boolean;
  isCoach: boolean;
  floating: Floating[];
  react: (emoji: string) => void;
  setMyHand: (raised: boolean) => void;
  lowerHand: (identity: string) => void;
};

export const SignalsContext = createContext<Signals | null>(null);

export function useCallSignals() {
  return useContext(SignalsContext);
}
