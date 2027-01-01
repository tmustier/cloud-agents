declare global {
  interface Window {
    /** Of `iphone.js`: where its keyboard truly begins. */
    keyboardTop?: () => number;
  }
}

/**
 * Where the keyboard begins on the glass, or the end of the page without one. Not what `visualViewport` says: a real
 * iPhone misreports that once it was turned, and a check that goes by the same number sees nothing wrong.
 */
export const keyboardTop = (of: Window = window): number =>
  of.keyboardTop?.() ?? of.visualViewport?.height ?? of.innerHeight;
