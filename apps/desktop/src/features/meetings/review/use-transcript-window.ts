import type {
  ReviewTurn,
  TranscriptReviewPage,
} from "@larity/contracts/transcript";
import { useQueries, useQuery } from "@tanstack/react-query";
import { transcriptBlockSize, transcriptPage } from "./use-meeting-transcript";

export function useTranscriptResults(
  meetingId: string,
  root: TranscriptReviewPage | undefined,
  q: string,
  speaker: string
) {
  const filtered = Boolean(q || speaker);
  const result = useQuery({
    queryKey: ["transcript-results", meetingId, root?.revision, q, speaker],
    enabled: Boolean(root && filtered),
    queryFn: ({ signal }) =>
      transcriptPage(
        meetingId,
        { revision: root?.revision ?? "", q, speaker },
        signal
      ),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 30_000,
  });
  return {
    first: filtered ? result.data : root,
    failed: filtered ? result.error : null,
    retry: () => {
      if (filtered) {
        result.refetch();
      }
    },
  };
}

async function transcriptBlock(
  meetingId: string,
  first: TranscriptReviewPage,
  start: number,
  q: string,
  speaker: string,
  signal: AbortSignal
) {
  const limit = Math.min(transcriptBlockSize, first.total - start);
  const turns: ReviewTurn[] = start === 0 ? [...first.turns] : [];
  const offset = q || speaker ? { skip: start } : { after: start - 1 };
  let cursor = start === 0 ? first.next : null;
  while (turns.length < limit) {
    const page = await transcriptPage(
      meetingId,
      {
        ...(cursor === null ? offset : { after: cursor }),
        revision: first.revision,
        q,
        speaker,
        limit: limit - turns.length,
      },
      signal
    );
    turns.push(...page.turns);
    if (page.next === null || page.next === cursor) {
      break;
    }
    cursor = page.next;
  }
  return turns;
}

export function useTranscriptWindow({
  meetingId,
  first,
  q,
  speaker,
  from,
  to,
}: {
  meetingId: string;
  first?: TranscriptReviewPage;
  q: string;
  speaker: string;
  from: number;
  to: number;
}) {
  const blocks: number[] = [];
  if (first && to >= 0) {
    const last = Math.min(first.total - 1, to + 15);
    for (
      let start = Math.floor(from / transcriptBlockSize) * transcriptBlockSize;
      start <= last;
      start += transcriptBlockSize
    ) {
      blocks.push(start);
    }
  }
  const pages = useQueries({
    queries: blocks.map((start) => ({
      queryKey: [
        "transcript-block",
        meetingId,
        first?.revision,
        q,
        speaker,
        start,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        first
          ? transcriptBlock(meetingId, first, start, q, speaker, signal)
          : [],
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: 30_000,
      retry: false,
      initialData:
        start === 0 &&
        first &&
        first.turns.length >= Math.min(first.total, transcriptBlockSize)
          ? first.turns
          : undefined,
    })),
  });
  return {
    at(index: number) {
      if (index < (first?.turns.length ?? 0)) {
        return first?.turns[index];
      }
      const start =
        Math.floor(index / transcriptBlockSize) * transcriptBlockSize;
      const page = pages[blocks.indexOf(start)];
      return page?.data?.[index - start];
    },
    error: pages.find((page) => page.error)?.error,
    retry: () => {
      for (const page of pages) {
        if (page.isError) {
          page.refetch();
        }
      }
    },
  };
}
