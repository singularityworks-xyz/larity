import { ai } from "../../runtime/gemini";

const EMBEDDING_MODEL = "gemini-embedding-2-preview";
const EMBEDDING_DIMENSIONALITY = 768;

export function usableEmbedding(values: number[]) {
  return (
    values.length === EMBEDDING_DIMENSIONALITY && values.every(Number.isFinite)
  );
}

export async function generateEmbedding(text: string): Promise<number[]> {
  const response = await ai.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: text,
    config: {
      outputDimensionality: EMBEDDING_DIMENSIONALITY,
    },
  });

  if (
    !response.embeddings ||
    response.embeddings.length === 0 ||
    !response.embeddings[0]?.values
  ) {
    throw new Error("Empty embedding returned from Gemini API");
  }

  const values = response.embeddings[0].values;
  if (!usableEmbedding(values)) {
    throw new Error("Unexpected meeting embedding dimensionality or values");
  }
  return values;
}
