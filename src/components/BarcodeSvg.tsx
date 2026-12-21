import { generateBarcodeBars } from '../utils/formatters.ts';

interface BarcodeSvgProps {
  code: string;
  height?: number;
  showText?: boolean;
}

export function BarcodeSvg({ code, height = 34, showText = true }: BarcodeSvgProps) {
  const bars = generateBarcodeBars(code);
  let x = 2;
  const elements: { x: number; w: number; fill: boolean }[] = [];
  bars.forEach((width, idx) => {
    const unitW = width * 1.4;
    elements.push({ x, w: unitW, fill: idx % 2 === 0 });
    x += unitW;
  });
  const totalWidth = x + 2;

  return (
    <div className="inline-flex flex-col items-center bg-white px-2 py-1 rounded border border-slate-200">
      <svg
        width={Math.max(110, totalWidth)}
        height={height}
        viewBox={`0 0 ${totalWidth} ${height}`}
        className="block"
        aria-label={`Código de barras ${code}`}
      >
        {elements.map((el, i) =>
          el.fill ? (
            <rect key={i} x={el.x} y={0} width={el.w} height={height} fill="#0F172A" />
          ) : null,
        )}
      </svg>
      {showText && (
        <span className="font-mono-num text-[10px] tracking-widest text-slate-700 mt-0.5">
          {code}
        </span>
      )}
    </div>
  );
}
