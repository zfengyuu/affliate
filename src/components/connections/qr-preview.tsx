const GRID_SIZE = 21;

function inFinderPattern(x: number, y: number, left: number, top: number) {
  const dx = x - left;
  const dy = y - top;
  if (dx < 0 || dx > 6 || dy < 0 || dy > 6) return null;
  return (
    dx === 0 ||
    dx === 6 ||
    dy === 0 ||
    dy === 6 ||
    (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4)
  );
}

function isPreviewModuleOn(x: number, y: number, seed: number) {
  const finder =
    inFinderPattern(x, y, 0, 0) ??
    inFinderPattern(x, y, GRID_SIZE - 7, 0) ??
    inFinderPattern(x, y, 0, GRID_SIZE - 7);
  if (finder !== null) return finder;
  return (x * 17 + y * 31 + x * y + seed * 13) % 5 < 2;
}

export function QrPreview({ generation }: { generation: number }) {
  const modules = Array.from({ length: GRID_SIZE * GRID_SIZE }, (_, index) => {
    const x = index % GRID_SIZE;
    const y = Math.floor(index / GRID_SIZE);
    return { x, y, on: isPreviewModuleOn(x, y, generation) };
  });

  return (
    <div
      aria-label="Mã QR mô phỏng; không thể quét để đăng nhập"
      className="mx-auto grid size-56 place-items-center rounded-xl border border-border bg-white p-3 shadow-sm"
      role="img"
    >
      <svg
        aria-hidden="true"
        className="size-full"
        shapeRendering="crispEdges"
        viewBox={`0 0 ${GRID_SIZE} ${GRID_SIZE}`}
      >
        <rect fill="white" height={GRID_SIZE} width={GRID_SIZE} />
        {modules
          .filter((module) => module.on)
          .map((module) => (
            <rect
              fill="#171717"
              height="1"
              key={`${module.x}-${module.y}`}
              width="1"
              x={module.x}
              y={module.y}
            />
          ))}
      </svg>
    </div>
  );
}
