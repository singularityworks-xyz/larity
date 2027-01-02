const spaces = /\s+/;

export function LiveAvatar({ name }: { name: string }) {
  const initials = name
    .trim()
    .split(spaces)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
  const tone =
    ((initials.charCodeAt(0) || 0) + (initials.charCodeAt(1) || 0)) % 5;
  return (
    <span aria-hidden className="live-avatar" data-tone={[0, 2, 1, 3, 4][tone]}>
      {initials || "?"}
    </span>
  );
}
