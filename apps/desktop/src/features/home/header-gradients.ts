import type { Appearance } from "../auth/appearance";

// Blurred-photo treatments inspired by the Gradient Archive reference board.
export const headerGradients = {
  // Highland
  Eucalyptus: `
    radial-gradient(ellipse 88% 42% at 71% 5%, #e4eddf 13%, transparent 97%),
    radial-gradient(ellipse 71% 30% at 13% 70%, #b5d5cc, transparent 90%),
    linear-gradient(157deg, #b7cfd9 7%, #e1eae4 38%, #a5c6c0 57%, #658f8f 76%, #aac9c3 96%)
  `,
  // Pasture
  "Yuzu Grove": `
    radial-gradient(ellipse 46% 60% at 10% 106%, #a6a968, transparent 96%),
    radial-gradient(ellipse 54% 50% at 106% 12%, #689fd4 12%, transparent 95%),
    linear-gradient(143deg, #a6c4e1 12%, #8fb8db 29%, #dedbb5 48%, #f5e39f 58%, #c8ce9d 74%, #bad3e4 95%)
  `,
  // Cashmere
  "Apricot Tea": `
    radial-gradient(ellipse 48% 58% at 96% 79%, #bf7347 3%, transparent 95%),
    radial-gradient(ellipse 62% 40% at 58% 1%, #edc99e, transparent 95%),
    linear-gradient(145deg, #d89970 8%, #f1d6a5 32%, #fff1dc 48%, #f4deae 62%, #d59457 79%, #c27943 95%)
  `,
  // Azalea
  "Wild Rose": `
    radial-gradient(ellipse 46% 16% at 59% 58%, #a08f81, transparent 97%),
    radial-gradient(ellipse 59% 53% at 23% 5%, #f7e5dd, transparent 97%),
    linear-gradient(155deg, #d791a6 11%, #edbcc6 36%, #f2dbd5 48%, #be979e 64%, #9c6278 84%, #d291ab 99%)
  `,
  // Narwhal
  Iris: `
    radial-gradient(ellipse 70% 73% at 9% 105%, #65439a 12%, #a084cc 50%, transparent 87%),
    radial-gradient(ellipse 72% 66% at 89% 5%, #e9aebb 12%, #f3c8d1 51%, transparent 94%),
    linear-gradient(150deg, #f1e6fa 16%, #f7dfe8 43%, #e0c5ee 63%, #a18ac5 93%)
  `,
  // Zermatt
  "Kyoto Dusk": `
    radial-gradient(ellipse 48% 65% at 96% 7%, #6690c3 7%, transparent 93%),
    radial-gradient(ellipse 33% 65% at 106% 102%, #5f81b3 3%, transparent 96%),
    linear-gradient(151deg, #5880b7 7%, #8cafd7 28%, #aeb1c8 44%, #fff1dd 58%, #f1c6ac 70%, #948fad 84%, #5579af 98%)
  `,
  // Avalanche
  Rainwashed: `
    radial-gradient(ellipse 85% 40% at 29% 15%, #c2ddeb, transparent 100%),
    radial-gradient(ellipse 36% 65% at 85% 107%, #7195b2, transparent 93%),
    linear-gradient(151deg, #98c0e0 11%, #d9e8ed 36%, #ecf3f4 49%, #abc3d6 63%, #7b9ab4 80%, #b7d2e2 98%)
  `,
  // Moonstone
  "Sea Glass": `
    radial-gradient(ellipse 52% 66% at 104% 6%, #79b6a9, transparent 96%),
    radial-gradient(ellipse 55% 24% at 29% 83%, #448f91, transparent 92%),
    linear-gradient(139deg, #96c9c3 8%, #bcdbce 26%, #f4f3de 45%, #d8ead5 56%, #90c2b2 68%, #4b9998 83%, #78b7b0 98%)
  `,
} satisfies Record<Appearance["palette"], string>;
