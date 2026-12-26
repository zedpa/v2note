export function createAsrSentences() {
  const indexed = new Map<number, string>();
  let legacy = "";

  return {
    append({ text, sentenceId }: { text: string; sentenceId?: number }): string {
      if (typeof sentenceId === "number" && Number.isFinite(sentenceId)) {
        indexed.set(sentenceId, text);
      } else {
        legacy += text;
      }

      return [...indexed]
        .sort(([left], [right]) => left - right)
        .map(([, sentence]) => sentence)
        .join("") + legacy;
    },
    clear(): void {
      indexed.clear();
      legacy = "";
    },
  };
}
