import type { Asset } from '../domain/examples';

// All equipment shares an isometric projection. The glyphs express station
// identity only. Dimensions and colours are not operational measurements.
type Paint = [top: string, front: string, side: string];
const steel: Paint = ['#f9fdff', '#cfdae2', '#89a1b5'];
const silver: Paint = ['#e4eef4', '#a6bac9', '#6d899f'];
const dark: Paint = ['#607993', '#2d475f', '#172f48'];
const black: Paint = ['#304e65', '#142f45', '#0c2033'];
const teal: Paint = ['#64e4d1', '#159f96', '#087571'];
const amber: Paint = ['#ffda78', '#eba33d', '#ba662c'];
const bread: Paint = ['#ffe09d', '#da8834', '#a75823'];
const glow: Paint = ['#ffe280', '#ffb84c', '#fc832b'];
const glass: Paint = ['#b2ece4', '#73cfc9', '#29918d'];
function point(x: number, y: number, z: number) {
  return [90 + x - y, 92 + (x + y) * 0.48 - z].join(',');
}
function Box({
  x,
  y,
  z,
  w,
  d,
  h,
  c = steel,
}: {
  x: number;
  y: number;
  z: number;
  w: number;
  d: number;
  h: number;
  c?: Paint;
}) {
  const a = point(x, y, z + h),
    b = point(x + w, y, z + h),
    f = point(x + w, y + d, z + h),
    g = point(x, y + d, z + h);
  return (
    <g strokeLinejoin="round" strokeWidth=".55">
      <polygon
        fill={c[1]}
        stroke={c[1]}
        points={[g, f, point(x + w, y + d, z), point(x, y + d, z)].join(' ')}
      />
      <polygon
        fill={c[2]}
        stroke={c[2]}
        points={[f, b, point(x + w, y, z), point(x + w, y + d, z)].join(' ')}
      />
      <polygon fill={c[0]} stroke={c[0]} points={[a, b, f, g].join(' ')} />
    </g>
  );
}
function Cylinder({
  x,
  y,
  z,
  r,
  h,
  c = steel,
}: {
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  c?: Paint;
}) {
  return (
    <g transform={`translate(${point(x, y, z)})`}>
      <ellipse rx={r} ry={r * 0.48} fill={c[2]} />
      <rect x={-r} y={-h} width={r * 2} height={h} fill={c[2]} />
      <path
        d={`M${-r},0 v${-h} h${r * 1.3} v${h + r * 0.457} Q${-r * 0.73},${r * 0.59} ${-r},0`}
        fill={c[1]}
      />
      <path d={`M${-r * 0.75},${r * 0.29} v${-h} h${r * 0.23} v${h + r * 0.1}`} fill={c[0]} opacity=".45" />
      <ellipse cy={-h} rx={r} ry={r * 0.48} fill={c[0]} />
    </g>
  );
}
const range = (count: number) => Array.from({ length: count }, (_, i) => i);
function Panel({ x, y, z }: { x: number; y: number; z: number }) {
  return (
    <>
      <Box x={x} y={y} z={z} w={11} d={2} h={16} c={dark} />
      <Box x={x + 1} y={y + 2} z={z + 8} w={9} d={0.4} h={6} c={glass} />
      {[teal, amber, steel].map((c, i) => (
        <Box key={i} x={x + 1 + i * 3.4} y={y + 2} z={z + 3} w={2.2} d={0.6} h={2.2} c={c} />
      ))}
    </>
  );
}
function Beacon({ x, y, z }: { x: number; y: number; z: number }) {
  return (
    <>
      <Cylinder x={x} y={y} z={z} r={1.6} h={6} c={dark} />
      <Cylinder x={x} y={y} z={z + 6} r={3} h={5} c={teal} />
    </>
  );
}
function Conveyor({
  x,
  y,
  z,
  w,
  loaves = false,
}: {
  x: number;
  y: number;
  z: number;
  w: number;
  loaves?: boolean;
}) {
  return (
    <>
      {[x + 2, x + w - 5].map((n) => (
        <g key={n}>
          <Box x={n} y={y + 2} z={0} w={3} d={3} h={z} c={dark} />
          <Box x={n} y={y + 21} z={0} w={3} d={3} h={z} c={silver} />
        </g>
      ))}
      <Box x={x} y={y} z={z} w={w} d={26} h={6} c={dark} />
      {range(Math.floor(w / 5)).map((i) => (
        <Box key={i} x={x + i * 5} y={y + 2} z={z + 6} w={4} d={22} h={1} c={silver} />
      ))}
      <Box x={x} y={y + 25} z={z + 2} w={w} d={1} h={4} c={teal} />
      {loaves &&
        range(Math.floor(w / 15)).map((i) => (
          <Box key={i} x={x + 2 + 15 * i} y={y + 7} z={z + 7} w={11} d={12} h={6} c={bread} />
        ))}
    </>
  );
}
function Mixer() {
  return (
    <>
      <Box x={-31} y={-23} z={0} w={58} d={50} h={6} c={dark} />
      <Box x={-29} y={-21} z={6} w={27} d={40} h={61} c={steel} />
      <Box x={-29} y={-21} z={6} w={27} d={40} h={10} c={teal} />
      <Cylinder x={9} y={10} z={5} r={24} h={30} c={silver} />
      <Cylinder x={9} y={10} z={33} r={26} h={5} c={steel} />
      <Cylinder x={9} y={10} z={38} r={22} h={0.5} c={dark} />
      <Cylinder x={9} y={10} z={38.5} r={18} h={0.6} c={bread} />
      <Cylinder x={9} y={10} z={39} r={3} h={25} c={steel} />
      <Box x={-30} y={-22} z={56} w={55} d={43} h={15} c={teal} />
      <Box x={-30} y={-22} z={71} w={55} d={43} h={4} />
      <Panel x={-24} y={19} z={33} />
      {range(5).map((i) => (
        <Box key={i} x={-20 + i * 4} y={-12} z={75} w={1.6} d={21} h={1} c={silver} />
      ))}
    </>
  );
}
function Oven({ hot = false }: { hot?: boolean }) {
  const band = hot ? amber : teal;
  return (
    <>
      <Box x={-35} y={-28} z={0} w={66} d={53} h={7} c={dark} />
      <Box x={-36} y={-29} z={7} w={68} d={55} h={49} c={steel} />
      <Box x={-36} y={-29} z={50} w={68} d={55} h={5} c={band} />
      <Box x={-36} y={-29} z={55} w={68} d={55} h={4} />
      <Box x={-31} y={26} z={13} w={44} d={2} h={33} c={dark} />
      <Box x={-28} y={28} z={16} w={38} d={1} h={27} c={black} />
      {range(3).map((i) => (
        <g key={i}>
          <Box x={-26} y={29} z={18 + i * 8} w={34} d={1} h={5} c={hot ? glow : glass} />
          {range(3).map((j) => (
            <Box
              key={j}
              x={-25 + j * 11}
              y={30}
              z={18 + i * 8}
              w={9}
              d={0.6}
              h={2.5}
              c={hot ? bread : silver}
            />
          ))}
        </g>
      ))}
      <Panel x={17} y={26} z={29} />
      <Box x={-32} y={30} z={44} w={46} d={3} h={2} c={silver} />
      {range(5).map((i) => (
        <Box key={i} x={32} y={-21} z={14 + 4 * i} w={1} d={36} h={1.6} c={dark} />
      ))}
      <Box x={-24} y={-20} z={59} w={25} d={20} h={4} c={silver} />
      {range(4).map((i) => (
        <Box key={i} x={-21 + 5 * i} y={-17} z={63} w={2.2} d={14} h={1} c={dark} />
      ))}
      {hot && (
        <>
          <Cylinder x={11} y={-17} z={59} r={7} h={16} c={silver} />
          <Cylinder x={11} y={-17} z={75} r={8} h={3} c={dark} />
        </>
      )}
      <Beacon x={22} y={13} z={59} />
    </>
  );
}
function LineMachine({ packer = false }: { packer?: boolean }) {
  return (
    <>
      <Box x={-26} y={-21} z={0} w={44} d={43} h={39} c={silver} />
      <Conveyor x={-54} y={-8} w={109} z={18} loaves={false} />
      <Box x={-25} y={-19} z={25} w={42} d={10} h={27} c={steel} />
      <Box x={-18} y={-7} z={25} w={33} d={22} h={17} c={packer ? amber : glass} />
      {[-25, 12].map((i) => (
        <Box key={i} x={i} y={17} z={25} w={5} d={6} h={23} c={steel} />
      ))}
      <Box x={-26} y={-20} z={43} w={44} d={44} h={12} c={teal} />
      {packer ? (
        <>
          <Box x={-22} y={-8} z={55} w={36} d={12} h={14} c={dark} />
          <Cylinder x={-4} y={-1} z={69} r={11} h={6} />
        </>
      ) : (
        <>
          <Box x={-16} y={-10} z={55} w={24} d={23} h={9} c={silver} />
          <Box x={-21} y={-15} z={64} w={34} d={33} h={10} c={steel} />
          <Box x={-19} y={-13} z={74} w={30} d={29} h={0.5} c={dark} />
        </>
      )}
      <Panel x={-25} y={23} z={31} />
      {[21, 37].map((i) => (
        <Box key={i} x={i} y={-2} z={25} w={13} d={14} h={packer ? 12 : 5} c={packer ? amber : bread} />
      ))}
      <Beacon x={12} y={17} z={55} />
    </>
  );
}
function Scale() {
  return (
    <>
      <Box x={-25} y={-22} z={0} w={47} d={43} h={24} c={steel} />
      <Box x={-25} y={-22} z={4} w={47} d={43} h={4} c={teal} />
      <Conveyor x={-48} y={-7} w={96} z={24} loaves />
      <Box x={-14} y={-22} z={24} w={10} d={8} h={35} c={dark} />
      <Box x={-25} y={-27} z={49} w={34} d={7} h={23} c={dark} />
      <Box x={-22} y={-19} z={55} w={28} d={1} h={14} c={glass} />
      {range(4).map((i) => (
        <Box key={i} x={-20 + i * 6} y={-18} z={56} w={4} d={1} h={3 + 2 * i} c={teal} />
      ))}
    </>
  );
}
function Truck({ loader = false }: { loader?: boolean }) {
  return (
    <>
      <Box x={-43} y={-19} z={9} w={80} d={39} h={14} c={dark} />
      <Box x={-40} y={-16} z={22} w={23} d={32} h={31} c={amber} />
      <Box x={-41} y={-17} z={34} w={23} d={34} h={15} c={dark} />
      <Box x={-36} y={17} z={35} w={15} d={1} h={13} c={glass} />
      <Box x={-44} y={-18} z={49} w={28} d={36} h={5} c={amber} />
      <Box x={-15} y={-21} z={22} w={56} d={43} h={22} c={loader ? teal : amber} />
      <Box x={-13} y={-18} z={44} w={51} d={37} h={1} c={dark} />
      {range(5).map((i) => (
        <Box key={i} x={-13 + 12 * i} y={22} z={24} w={4} d={2} h={19} c={loader ? teal : amber} />
      ))}
      {[-29, 11, 32].map((i) => (
        <g key={i} transform={`translate(${point(i, 23, 11)}) skewY(26)`}>
          <circle r={11} fill={black[1]} />
          <circle r={6} fill={silver[2]} />
          <circle r={3} fill={steel[1]} />
        </g>
      ))}
      {loader && (
        <>
          <Box x={14} y={-9} z={44} w={11} d={14} h={30} c={amber} />
          <Box x={-24} y={-9} z={68} w={49} d={12} h={9} c={amber} />
          <Box x={-27} y={-12} z={60} w={13} d={18} h={11} c={black} />
        </>
      )}
    </>
  );
}
function Unit({ asset }: { asset: Asset }) {
  switch (asset) {
    case 'mixer':
      return <Mixer />;
    case 'proofer':
      return <Oven />;
    case 'oven':
      return <Oven hot />;
    case 'packer':
      return <LineMachine packer />;
    case 'scale':
      return <Scale />;
    case 'truck':
      return <Truck />;
    case 'loader':
      return <Truck loader />;
    case 'fuel':
      return (
        <>
          <Cylinder x={0} y={0} z={0} r={32} h={64} c={silver} />
          <Cylinder x={0} y={0} z={38} r={33} h={13} c={teal} />
          <Cylinder x={0} y={0} z={65} r={10} h={7} c={dark} />
        </>
      );
    case 'machine':
      return (
        <>
          <Box x={-27} y={-22} z={0} w={54} d={44} h={56} c={steel} />
          <Box x={-28} y={-23} z={55} w={56} d={46} h={6} c={teal} />
          <Panel x={5} y={22} z={29} />
          <Beacon x={15} y={9} z={61} />
          {range(4).map((i) => (
            <Box key={i} x={-21} y={22} z={27 + i * 5} w={18} d={1} h={2} c={dark} />
          ))}
        </>
      );
    default:
      return <LineMachine />;
  }
}
export function Machine({ asset, className }: { asset: Asset; className?: string }) {
  return (
    <svg className={className} viewBox="0 -4 180 154" fill="none" aria-hidden="true">
      <ellipse cx="91" cy="102" rx="67" ry="29" fill="#2b5773" opacity=".08" />
      <Box x={-40} y={-38} z={-8} w={80} d={76} h={6} c={['#e8f1f6', '#bbccd8', '#91a9bc']} />
      <Box x={-40} y={-38} z={-2} w={80} d={76} h={2} c={['#e6eef4', '#f6fbff', '#c6d7e1']} />
      <Unit asset={asset} />
    </svg>
  );
}
