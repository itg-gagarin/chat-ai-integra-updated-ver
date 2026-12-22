/* @ds-bundle: {"format":4,"namespace":"INTECDesignSystem_131171","components":[{"name":"Button","sourcePath":"components/actions/Button.jsx"},{"name":"IconButton","sourcePath":"components/actions/IconButton.jsx"},{"name":"BarChart","sourcePath":"components/charts/BarChart.jsx"},{"name":"DonutChart","sourcePath":"components/charts/DonutChart.jsx"},{"name":"LineChart","sourcePath":"components/charts/LineChart.jsx"},{"name":"ProgressRing","sourcePath":"components/charts/ProgressRing.jsx"},{"name":"Sparkline","sourcePath":"components/charts/Sparkline.jsx"},{"name":"CATEGORICAL","sourcePath":"components/charts/useWidth.js"},{"name":"ChartTip","sourcePath":"components/charts/useWidth.js"},{"name":"DataTable","sourcePath":"components/data/DataTable.jsx"},{"name":"Checkbox","sourcePath":"components/forms/Checkbox.jsx"},{"name":"Field","sourcePath":"components/forms/Field.jsx"},{"name":"Input","sourcePath":"components/forms/Input.jsx"},{"name":"Radio","sourcePath":"components/forms/Radio.jsx"},{"name":"Segmented","sourcePath":"components/forms/Segmented.jsx"},{"name":"Select","sourcePath":"components/forms/Select.jsx"},{"name":"Toggle","sourcePath":"components/forms/Toggle.jsx"},{"name":"Icon","sourcePath":"components/icons/Icon.jsx"},{"name":"CountBadge","sourcePath":"components/status/CountBadge.jsx"},{"name":"StatusPill","sourcePath":"components/status/StatusPill.jsx"},{"name":"Card","sourcePath":"components/surfaces/Card.jsx"},{"name":"Dialog","sourcePath":"components/surfaces/Dialog.jsx"},{"name":"StatTile","sourcePath":"components/surfaces/StatTile.jsx"},{"name":"Tooltip","sourcePath":"components/surfaces/Tooltip.jsx"}],"sourceHashes":{"components/actions/Button.jsx":"f5a85ab2ea68","components/actions/IconButton.jsx":"4e7406477700","components/charts/BarChart.jsx":"710278de04ac","components/charts/DonutChart.jsx":"8cb8ae34d901","components/charts/LineChart.jsx":"1148c99cc41f","components/charts/ProgressRing.jsx":"f4bbc3fa1b39","components/charts/Sparkline.jsx":"b813553520be","components/charts/useWidth.js":"738287160b6d","components/data/DataTable.jsx":"c67c7987a4de","components/forms/Checkbox.jsx":"227dedcfc9ca","components/forms/Field.jsx":"8eb3b5670a34","components/forms/Input.jsx":"04155d53f069","components/forms/Radio.jsx":"c1cb0df29ee3","components/forms/Segmented.jsx":"f4f4765c9440","components/forms/Select.jsx":"39518842013e","components/forms/Toggle.jsx":"64cedb437346","components/icons/Icon.jsx":"8b69ea825de2","components/status/CountBadge.jsx":"908931dea86c","components/status/StatusPill.jsx":"48f3e6774803","components/surfaces/Card.jsx":"3b33d5c4f082","components/surfaces/Dialog.jsx":"a176505f26fd","components/surfaces/StatTile.jsx":"fa9036fb574d","components/surfaces/Tooltip.jsx":"290cfdcee6e0","ui_kits/workspace/Dashboard.jsx":"37ffec81a094","ui_kits/workspace/OrderDetail.jsx":"fe2ccb042f71","ui_kits/workspace/OrdersList.jsx":"dbf75325053b","ui_kits/workspace/Shell.jsx":"64f29d6e960b","ui_kits/workspace/data.js":"fd4257ad4ed8"},"inlinedExternals":[],"unexposedExports":[{"name":"useWidth","sourcePath":"components/charts/useWidth.js"}]} */

(() => {

const __ds_ns = (window.INTECDesignSystem_131171 = window.INTECDesignSystem_131171 || {});

const __ds_scope = {};

(__ds_ns.__errors = __ds_ns.__errors || []);

// components/charts/ProgressRing.jsx
try { (() => {
function ProgressRing({
  value = 0,
  size = 56,
  stroke = 6,
  label,
  color = 'var(--brand-advance)',
  style
}) {
  const r = (size - stroke) / 2,
    c = 2 * Math.PI * r,
    v = Math.max(0, Math.min(100, value));
  return /*#__PURE__*/React.createElement("div", {
    style: {
      position: 'relative',
      width: size,
      height: size,
      flexShrink: 0,
      ...style
    }
  }, /*#__PURE__*/React.createElement("svg", {
    width: size,
    height: size,
    style: {
      transform: 'rotate(-90deg)',
      display: 'block'
    }
  }, /*#__PURE__*/React.createElement("circle", {
    cx: size / 2,
    cy: size / 2,
    r: r,
    fill: "none",
    stroke: "var(--chart-grid)",
    strokeWidth: stroke
  }), /*#__PURE__*/React.createElement("circle", {
    cx: size / 2,
    cy: size / 2,
    r: r,
    fill: "none",
    stroke: color,
    strokeWidth: stroke,
    strokeDasharray: c,
    strokeDashoffset: c * (1 - v / 100),
    strokeLinecap: "round"
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      position: 'absolute',
      inset: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      font: '600 ' + Math.max(11, Math.round(size / 4.5)) + 'px/1 var(--font-numeric)',
      color: 'var(--text-default)'
    }
  }, label != null ? label : Math.round(v) + '%'));
}
Object.assign(__ds_scope, { ProgressRing });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/charts/ProgressRing.jsx", error: String((e && e.message) || e) }); }

// components/charts/Sparkline.jsx
try { (() => {
function Sparkline({
  values = [],
  width = 120,
  height = 32,
  area = true,
  color = 'var(--brand-advance)',
  style
}) {
  if (values.length < 2) return null;
  const min = Math.min(...values),
    max = Math.max(...values),
    r = max - min || 1;
  const X = i => width * i / (values.length - 1),
    Y = v => 2 + (height - 4) * (1 - (v - min) / r);
  const d = values.map((v, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1)).join(' ');
  return /*#__PURE__*/React.createElement("svg", {
    width: width,
    height: height,
    style: {
      display: 'block',
      overflow: 'visible',
      ...style
    }
  }, area && /*#__PURE__*/React.createElement("path", {
    d: d + ' L' + width + ' ' + height + ' L0 ' + height + ' Z',
    fill: color,
    opacity: 0.12
  }), /*#__PURE__*/React.createElement("path", {
    d: d,
    fill: "none",
    stroke: color,
    strokeWidth: 1.5,
    strokeLinejoin: "round",
    strokeLinecap: "round"
  }));
}
Object.assign(__ds_scope, { Sparkline });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/charts/Sparkline.jsx", error: String((e && e.message) || e) }); }

// components/charts/useWidth.js
try { (() => {
const {
  useState,
  useRef,
  useEffect
} = React;
function useWidth(initial = 600) {
  const ref = useRef(null);
  const [w, setW] = useState(initial);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(80, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}
const CATEGORICAL = ['var(--brand-advance)', 'var(--brand-commit)', 'var(--status-amber)', 'var(--brand-sales)', 'var(--status-emerald)'];
function ChartTip({
  x,
  y,
  label,
  value
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      position: 'absolute',
      left: x,
      top: y,
      transform: 'translate(-50%, calc(-100% - 8px))',
      pointerEvents: 'none',
      zIndex: 5,
      background: 'var(--surface-ink)',
      color: 'var(--text-on-ink)',
      borderRadius: 'var(--radius-sm)',
      boxShadow: 'var(--shadow-floating)',
      padding: 'var(--space-1) var(--space-2)',
      whiteSpace: 'nowrap',
      font: '400 12px/1.4 var(--font-body)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      opacity: .75
    }
  }, label), /*#__PURE__*/React.createElement("div", {
    style: {
      font: '600 12px/1.4 var(--font-numeric)',
      fontVariantNumeric: 'tabular-nums'
    }
  }, value));
}
Object.assign(__ds_scope, { useWidth, CATEGORICAL, ChartTip });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/charts/useWidth.js", error: String((e && e.message) || e) }); }

// components/charts/BarChart.jsx
try { (() => {
const {
  useState
} = React;
function BarChart({
  data = [],
  height = 200,
  categorical = false,
  format = v => v.toLocaleString(),
  yTicks = 4,
  style
}) {
  const [ref, W] = __ds_scope.useWidth();
  const [hi, setHi] = useState(-1);
  const pad = {
    l: 36,
    r: 8,
    t: 8,
    b: 24
  };
  const max = Math.max(1, ...data.map(d => d.value));
  const nice = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / nice) * nice;
  const iw = W - pad.l - pad.r,
    ih = height - pad.t - pad.b;
  const bw = iw / Math.max(1, data.length);
  return /*#__PURE__*/React.createElement("div", {
    ref: ref,
    style: {
      position: 'relative',
      width: '100%',
      ...style
    }
  }, /*#__PURE__*/React.createElement("svg", {
    width: W,
    height: height,
    style: {
      display: 'block'
    }
  }, Array.from({
    length: yTicks + 1
  }, (_, i) => {
    const y = pad.t + ih - ih * i / yTicks;
    return /*#__PURE__*/React.createElement("g", {
      key: i
    }, /*#__PURE__*/React.createElement("line", {
      x1: pad.l,
      x2: W - pad.r,
      y1: y,
      y2: y,
      stroke: "var(--chart-grid)"
    }), /*#__PURE__*/React.createElement("text", {
      x: pad.l - 8,
      y: y + 4,
      textAnchor: "end",
      style: {
        font: '400 11px var(--font-numeric)',
        fill: 'var(--text-muted)'
      }
    }, format(top * i / yTicks)));
  }), data.map((d, i) => {
    const h = d.value / top * ih;
    const x = pad.l + i * bw + bw * 0.2;
    return /*#__PURE__*/React.createElement("g", {
      key: i,
      onMouseEnter: () => setHi(i),
      onMouseLeave: () => setHi(-1)
    }, /*#__PURE__*/React.createElement("rect", {
      x: pad.l + i * bw,
      y: pad.t,
      width: bw,
      height: ih,
      fill: "transparent"
    }), /*#__PURE__*/React.createElement("rect", {
      x: x,
      y: pad.t + ih - h,
      width: bw * 0.6,
      height: h,
      rx: 4,
      fill: categorical ? __ds_scope.CATEGORICAL[i % 5] : 'var(--brand-advance)',
      opacity: hi === -1 || hi === i ? 1 : 0.6
    }), /*#__PURE__*/React.createElement("text", {
      x: x + bw * 0.3,
      y: height - 6,
      textAnchor: "middle",
      style: {
        font: '400 11px var(--font-body)',
        fill: 'var(--text-muted)'
      }
    }, d.label));
  })), hi >= 0 && /*#__PURE__*/React.createElement(__ds_scope.ChartTip, {
    x: pad.l + hi * bw + bw / 2,
    y: pad.t + ih - data[hi].value / top * ih,
    label: data[hi].label,
    value: format(data[hi].value)
  }));
}
Object.assign(__ds_scope, { BarChart });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/charts/BarChart.jsx", error: String((e && e.message) || e) }); }

// components/charts/DonutChart.jsx
try { (() => {
const {
  useState
} = React;
function DonutChart({
  data = [],
  size = 160,
  thickness = 22,
  centerLabel,
  centerValue,
  legend = true,
  format = v => v.toLocaleString(),
  style
}) {
  const [hi, setHi] = useState(-1);
  const total = data.reduce((a, d) => a + d.value, 0) || 1;
  const r = (size - thickness) / 2,
    c = 2 * Math.PI * r,
    gap = data.length > 1 ? 2 : 0;
  let acc = 0;
  const segs = data.map((d, i) => {
    const len = d.value / total * c;
    const s = {
      d,
      i,
      len: Math.max(0, len - gap),
      off: -acc,
      color: d.color || __ds_scope.CATEGORICAL[i % 5]
    };
    acc += len;
    return s;
  });
  const cur = hi >= 0 ? data[hi] : null;
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-6)',
      flexWrap: 'wrap',
      ...style
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      position: 'relative',
      width: size,
      height: size,
      flexShrink: 0
    }
  }, /*#__PURE__*/React.createElement("svg", {
    width: size,
    height: size,
    style: {
      transform: 'rotate(-90deg)',
      display: 'block'
    }
  }, /*#__PURE__*/React.createElement("circle", {
    cx: size / 2,
    cy: size / 2,
    r: r,
    fill: "none",
    stroke: "var(--chart-grid)",
    strokeWidth: thickness
  }), segs.map(s => /*#__PURE__*/React.createElement("circle", {
    key: s.i,
    cx: size / 2,
    cy: size / 2,
    r: r,
    fill: "none",
    stroke: s.color,
    strokeWidth: hi === s.i ? thickness + 4 : thickness,
    strokeDasharray: s.len + ' ' + (c - s.len),
    strokeDashoffset: s.off,
    onMouseEnter: () => setHi(s.i),
    onMouseLeave: () => setHi(-1),
    style: {
      transition: 'stroke-width var(--duration-fast) var(--ease-standard)',
      cursor: 'default'
    }
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      position: 'absolute',
      inset: 0,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      pointerEvents: 'none',
      textAlign: 'center'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      font: '600 18px/1.2 var(--font-display)',
      letterSpacing: '-0.01em',
      color: 'var(--text-default)',
      fontVariantNumeric: 'tabular-nums'
    }
  }, cur ? format(cur.value) : centerValue != null ? centerValue : format(total)), /*#__PURE__*/React.createElement("div", {
    style: {
      font: '400 11px/1.4 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, cur ? cur.label : centerLabel || 'Total'))), legend && /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      minWidth: 160,
      display: 'flex',
      flexDirection: 'column',
      gap: 'var(--space-3)'
    }
  }, segs.map(s => /*#__PURE__*/React.createElement("div", {
    key: s.i,
    onMouseEnter: () => setHi(s.i),
    onMouseLeave: () => setHi(-1),
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      font: '400 13px/1.4 var(--font-body)',
      color: 'var(--text-default)',
      opacity: hi === -1 || hi === s.i ? 1 : 0.5
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      width: 8,
      height: 8,
      borderRadius: 2,
      background: s.color,
      flexShrink: 0
    }
  }), /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1
    }
  }, s.d.label), /*#__PURE__*/React.createElement("span", {
    style: {
      fontWeight: 500,
      fontVariantNumeric: 'tabular-nums'
    }
  }, format(s.d.value))))));
}
Object.assign(__ds_scope, { DonutChart });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/charts/DonutChart.jsx", error: String((e && e.message) || e) }); }

// components/charts/LineChart.jsx
try { (() => {
const {
  useState
} = React;
function LineChart({
  data = [],
  height = 200,
  area = true,
  format = v => v.toLocaleString(),
  yTicks = 4,
  style
}) {
  const [ref, W] = __ds_scope.useWidth();
  const [hi, setHi] = useState(-1);
  const pad = {
    l: 36,
    r: 12,
    t: 8,
    b: 24
  };
  const max = Math.max(1, ...data.map(d => d.value));
  const nice = Math.pow(10, Math.floor(Math.log10(max)));
  const top = Math.ceil(max / nice) * nice;
  const iw = W - pad.l - pad.r,
    ih = height - pad.t - pad.b;
  const X = i => pad.l + (data.length < 2 ? iw / 2 : iw * i / (data.length - 1));
  const Y = v => pad.t + ih - v / top * ih;
  const line = data.map((d, i) => (i ? 'L' : 'M') + X(i) + ' ' + Y(d.value)).join(' ');
  const fill = line + ' L' + X(data.length - 1) + ' ' + (pad.t + ih) + ' L' + X(0) + ' ' + (pad.t + ih) + ' Z';
  const step = Math.ceil(data.length / 8);
  return /*#__PURE__*/React.createElement("div", {
    ref: ref,
    style: {
      position: 'relative',
      width: '100%',
      ...style
    },
    onMouseMove: e => {
      const r = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - r.left;
      let b = 0,
        bd = 1e9;
      data.forEach((_, i) => {
        const d = Math.abs(X(i) - x);
        if (d < bd) {
          bd = d;
          b = i;
        }
      });
      setHi(b);
    },
    onMouseLeave: () => setHi(-1)
  }, /*#__PURE__*/React.createElement("svg", {
    width: W,
    height: height,
    style: {
      display: 'block'
    }
  }, Array.from({
    length: yTicks + 1
  }, (_, i) => {
    const y = pad.t + ih - ih * i / yTicks;
    return /*#__PURE__*/React.createElement("g", {
      key: i
    }, /*#__PURE__*/React.createElement("line", {
      x1: pad.l,
      x2: W - pad.r,
      y1: y,
      y2: y,
      stroke: "var(--chart-grid)"
    }), /*#__PURE__*/React.createElement("text", {
      x: pad.l - 8,
      y: y + 4,
      textAnchor: "end",
      style: {
        font: '400 11px var(--font-numeric)',
        fill: 'var(--text-muted)'
      }
    }, format(top * i / yTicks)));
  }), area && /*#__PURE__*/React.createElement("path", {
    d: fill,
    fill: "var(--brand-advance)",
    opacity: 0.12
  }), /*#__PURE__*/React.createElement("path", {
    d: line,
    fill: "none",
    stroke: "var(--brand-advance)",
    strokeWidth: 2,
    strokeLinejoin: "round"
  }), data.map((d, i) => i % step === 0 && /*#__PURE__*/React.createElement("text", {
    key: i,
    x: X(i),
    y: height - 6,
    textAnchor: "middle",
    style: {
      font: '400 11px var(--font-body)',
      fill: 'var(--text-muted)'
    }
  }, d.label)), hi >= 0 && /*#__PURE__*/React.createElement("g", null, /*#__PURE__*/React.createElement("line", {
    x1: X(hi),
    x2: X(hi),
    y1: pad.t,
    y2: pad.t + ih,
    stroke: "var(--border-strong)"
  }), /*#__PURE__*/React.createElement("circle", {
    cx: X(hi),
    cy: Y(data[hi].value),
    r: 4,
    fill: "var(--surface-card)",
    stroke: "var(--brand-advance)",
    strokeWidth: 2
  }))), hi >= 0 && /*#__PURE__*/React.createElement(__ds_scope.ChartTip, {
    x: X(hi),
    y: Y(data[hi].value),
    label: data[hi].label,
    value: format(data[hi].value)
  }));
}
Object.assign(__ds_scope, { LineChart });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/charts/LineChart.jsx", error: String((e && e.message) || e) }); }

// components/forms/Field.jsx
try { (() => {
function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
  style
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 6,
      minWidth: 0,
      ...style
    }
  }, label && /*#__PURE__*/React.createElement("label", {
    htmlFor: htmlFor,
    style: {
      font: '500 12px/1.4 var(--font-body)',
      color: 'var(--text-default)'
    }
  }, label), children, (error || hint) && /*#__PURE__*/React.createElement("div", {
    style: {
      font: '400 12px/1.4 var(--font-body)',
      color: error ? 'var(--status-red)' : 'var(--text-muted)'
    }
  }, error || hint));
}
Object.assign(__ds_scope, { Field });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Field.jsx", error: String((e && e.message) || e) }); }

// components/forms/Radio.jsx
try { (() => {
const {
  useState
} = React;
function Radio({
  options = [],
  value,
  defaultValue,
  onChange,
  name,
  direction = 'column',
  disabled,
  style
}) {
  const norm = options.map(o => typeof o === 'object' ? o : {
    value: o,
    label: String(o)
  });
  const [inner, setInner] = useState(defaultValue);
  const cur = value !== undefined ? value : inner;
  const pick = v => {
    if (disabled) return;
    setInner(v);
    onChange && onChange(v);
  };
  return /*#__PURE__*/React.createElement("div", {
    role: "radiogroup",
    "aria-label": name,
    style: {
      display: 'flex',
      flexDirection: direction,
      gap: direction === 'row' ? 'var(--space-4)' : 'var(--space-2)',
      opacity: disabled ? 0.5 : 1,
      ...style
    }
  }, norm.map(o => {
    const on = o.value === cur;
    return /*#__PURE__*/React.createElement("label", {
      key: o.value,
      onClick: () => pick(o.value),
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 'var(--space-2)',
        cursor: disabled ? 'not-allowed' : 'pointer',
        font: '400 13px/1.5 var(--font-body)',
        color: 'var(--text-default)'
      }
    }, /*#__PURE__*/React.createElement("span", {
      role: "radio",
      "aria-checked": on,
      tabIndex: 0,
      onKeyDown: e => {
        if (e.key === ' ') {
          e.preventDefault();
          pick(o.value);
        }
      },
      style: {
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: 16,
        height: 16,
        flexShrink: 0,
        boxSizing: 'border-box',
        borderRadius: '50%',
        border: '1px solid ' + (on ? 'var(--brand-advance)' : 'var(--border-strong)'),
        background: 'var(--surface-card)',
        outline: 'none'
      }
    }, on && /*#__PURE__*/React.createElement("span", {
      style: {
        width: 8,
        height: 8,
        borderRadius: '50%',
        background: 'var(--brand-advance)'
      }
    })), o.label);
  }));
}
Object.assign(__ds_scope, { Radio });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Radio.jsx", error: String((e && e.message) || e) }); }

// components/forms/Segmented.jsx
try { (() => {
const {
  useState
} = React;
function Segmented({
  options = [],
  value,
  defaultValue,
  onChange,
  size = 'md',
  style
}) {
  const norm = options.map(o => typeof o === 'object' ? o : {
    value: o,
    label: String(o)
  });
  const [inner, setInner] = useState(defaultValue !== undefined ? defaultValue : norm[0] && norm[0].value);
  const cur = value !== undefined ? value : inner;
  const h = size === 'sm' ? 24 : 28;
  return /*#__PURE__*/React.createElement("div", {
    role: "tablist",
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 2,
      padding: 2,
      boxSizing: 'border-box',
      background: 'var(--surface-card)',
      border: '1px solid var(--border-default)',
      borderRadius: 'var(--radius-sm)',
      ...style
    }
  }, norm.map(o => {
    const on = o.value === cur;
    return /*#__PURE__*/React.createElement("button", {
      key: o.value,
      role: "tab",
      "aria-selected": on,
      type: "button",
      onClick: () => {
        setInner(o.value);
        onChange && onChange(o.value);
      },
      style: {
        height: h,
        minWidth: h + 8,
        padding: '0 var(--space-2)',
        border: 0,
        borderRadius: 'var(--radius-xs)',
        cursor: 'pointer',
        background: on ? 'var(--surface-subtle)' : 'transparent',
        color: on ? 'var(--text-default)' : 'var(--text-muted)',
        font: (on ? '600 ' : '500 ') + '12px/1 var(--font-body)',
        transition: 'background var(--duration-fast) var(--ease-standard)'
      }
    }, o.label);
  }));
}
Object.assign(__ds_scope, { Segmented });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Segmented.jsx", error: String((e && e.message) || e) }); }

// components/forms/Toggle.jsx
try { (() => {
const {
  useState
} = React;
function Toggle({
  checked,
  defaultChecked,
  onChange,
  label,
  disabled,
  style
}) {
  const [inner, setInner] = useState(!!defaultChecked);
  const on = checked !== undefined ? checked : inner;
  const flip = () => {
    if (disabled) return;
    setInner(!on);
    onChange && onChange(!on);
  };
  return /*#__PURE__*/React.createElement("label", {
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      cursor: disabled ? 'not-allowed' : 'pointer',
      opacity: disabled ? 0.5 : 1,
      font: '400 13px/1.5 var(--font-body)',
      color: 'var(--text-default)',
      ...style
    }
  }, /*#__PURE__*/React.createElement("span", {
    role: "switch",
    "aria-checked": on,
    tabIndex: 0,
    onClick: e => {
      e.preventDefault();
      flip();
    },
    onKeyDown: e => {
      if (e.key === ' ') {
        e.preventDefault();
        flip();
      }
    },
    style: {
      position: 'relative',
      width: 36,
      height: 20,
      flexShrink: 0,
      borderRadius: 'var(--radius-pill)',
      background: on ? 'var(--brand-advance)' : 'var(--border-strong)',
      transition: 'background var(--duration-fast) var(--ease-standard)',
      outline: 'none'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      position: 'absolute',
      top: 2,
      left: on ? 18 : 2,
      width: 16,
      height: 16,
      borderRadius: '50%',
      background: 'var(--white)',
      boxShadow: '0 1px 2px rgb(0 0 0 / .2)',
      transition: 'left var(--duration-fast) var(--ease-standard)'
    }
  })), label && /*#__PURE__*/React.createElement("span", {
    onClick: e => {
      e.preventDefault();
      flip();
    }
  }, label));
}
Object.assign(__ds_scope, { Toggle });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Toggle.jsx", error: String((e && e.message) || e) }); }

// components/icons/Icon.jsx
try { (() => {
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
const LUCIDE = 'https://unpkg.com/lucide-static@0.469.0/icons/';
function Icon({
  name,
  size = 16,
  color = 'currentColor',
  label,
  style,
  ...rest
}) {
  const url = 'url(' + ((window.__resources && window.__resources['ic_' + name]) || (LUCIDE + name + '.svg')) + ')';
  return /*#__PURE__*/React.createElement("span", _extends({
    role: label ? 'img' : undefined,
    "aria-label": label,
    "aria-hidden": label ? undefined : true
  }, rest, {
    style: {
      display: 'inline-block',
      flexShrink: 0,
      width: size,
      height: size,
      backgroundColor: color,
      WebkitMaskImage: url,
      maskImage: url,
      WebkitMaskSize: '100% 100%',
      maskSize: '100% 100%',
      WebkitMaskRepeat: 'no-repeat',
      maskRepeat: 'no-repeat',
      ...style
    }
  }));
}
Object.assign(__ds_scope, { Icon });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/icons/Icon.jsx", error: String((e && e.message) || e) }); }

// components/actions/Button.jsx
try { (() => {
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
const {
  useState
} = React;
const VARIANTS = {
  advance: {
    bg: 'var(--brand-advance)',
    hover: 'var(--brand-advance-hover)',
    fg: 'var(--on-color-advance)',
    bd: 'transparent'
  },
  commit: {
    bg: 'var(--brand-commit)',
    hover: 'var(--brand-commit-hover)',
    fg: 'var(--on-color-commit)',
    bd: 'transparent'
  },
  secondary: {
    bg: 'var(--surface-tint)',
    hover: 'var(--surface-tint-strong)',
    fg: 'var(--text-on-tint)',
    bd: 'transparent'
  },
  outline: {
    bg: 'var(--surface-card)',
    hover: 'var(--surface-hover)',
    fg: 'var(--text-default)',
    bd: 'var(--border-default)'
  },
  ghost: {
    bg: 'transparent',
    hover: 'var(--surface-subtle)',
    fg: 'var(--text-default)',
    bd: 'transparent'
  },
  destructive: {
    bg: 'var(--status-red)',
    hover: 'color-mix(in oklch, var(--status-red) 86%, black)',
    fg: 'var(--on-color-red)',
    bd: 'transparent'
  }
};
function Button({
  variant = 'outline',
  size = 'md',
  icon,
  iconRight,
  disabled,
  fullWidth,
  children,
  style,
  type = 'button',
  ...rest
}) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const v = VARIANTS[variant] || VARIANTS.outline;
  const sm = size === 'sm';
  return /*#__PURE__*/React.createElement("button", _extends({
    type: type,
    disabled: disabled
  }, rest, {
    onMouseEnter: e => {
      setHover(true);
      rest.onMouseEnter && rest.onMouseEnter(e);
    },
    onMouseLeave: e => {
      setHover(false);
      rest.onMouseLeave && rest.onMouseLeave(e);
    },
    onFocus: e => {
      setFocus(e.target.matches(':focus-visible'));
      rest.onFocus && rest.onFocus(e);
    },
    onBlur: e => {
      setFocus(false);
      rest.onBlur && rest.onBlur(e);
    },
    style: {
      display: fullWidth ? 'flex' : 'inline-flex',
      width: fullWidth ? '100%' : undefined,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 'var(--space-2)',
      height: sm ? 28 : size === 'lg' ? 'var(--control-height-lg)' : 'var(--control-height)',
      padding: sm ? '0 var(--space-2)' : '0 var(--space-3)',
      boxSizing: 'border-box',
      background: hover && !disabled ? v.hover : v.bg,
      color: v.fg,
      border: '1px solid ' + v.bd,
      borderRadius: 'var(--radius-sm)',
      font: '500 ' + (sm ? 12 : 13) + 'px/1 var(--font-body)',
      whiteSpace: 'nowrap',
      cursor: disabled ? 'default' : 'pointer',
      opacity: disabled ? 0.5 : 1,
      pointerEvents: disabled ? 'none' : undefined,
      outline: 'none',
      boxShadow: focus ? 'var(--focus-ring)' : 'none',
      transition: 'background var(--duration-fast) var(--ease-standard)',
      ...style
    }
  }), icon && /*#__PURE__*/React.createElement(__ds_scope.Icon, {
    name: icon,
    size: sm ? 14 : 15
  }), children, iconRight && /*#__PURE__*/React.createElement(__ds_scope.Icon, {
    name: iconRight,
    size: sm ? 14 : 15
  }));
}
Object.assign(__ds_scope, { Button });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/actions/Button.jsx", error: String((e && e.message) || e) }); }

// components/actions/IconButton.jsx
try { (() => {
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
const {
  useState
} = React;
function IconButton({
  icon,
  label,
  variant = 'outline',
  size = 32,
  disabled,
  style,
  ...rest
}) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const ghost = variant === 'ghost';
  return /*#__PURE__*/React.createElement("button", _extends({
    type: "button",
    "aria-label": label,
    title: label,
    disabled: disabled
  }, rest, {
    onMouseEnter: () => setHover(true),
    onMouseLeave: () => setHover(false),
    onFocus: e => setFocus(e.target.matches(':focus-visible')),
    onBlur: () => setFocus(false),
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: size,
      height: size,
      padding: 0,
      boxSizing: 'border-box',
      background: hover && !disabled ? ghost ? 'var(--surface-subtle)' : 'var(--surface-hover)' : ghost ? 'transparent' : 'var(--surface-card)',
      border: '1px solid ' + (ghost ? 'transparent' : 'var(--border-default)'),
      borderRadius: 'var(--radius-sm)',
      color: hover ? 'var(--text-default)' : 'var(--text-muted)',
      cursor: disabled ? 'default' : 'pointer',
      opacity: disabled ? 0.4 : 1,
      pointerEvents: disabled ? 'none' : undefined,
      outline: 'none',
      boxShadow: focus ? 'var(--focus-ring)' : 'none',
      transition: 'background var(--duration-fast) var(--ease-standard)',
      ...style
    }
  }), /*#__PURE__*/React.createElement(__ds_scope.Icon, {
    name: icon,
    size: Math.round(size / 2.1)
  }));
}
Object.assign(__ds_scope, { IconButton });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/actions/IconButton.jsx", error: String((e && e.message) || e) }); }

// components/forms/Checkbox.jsx
try { (() => {
const {
  useState
} = React;
function Checkbox({
  checked,
  defaultChecked,
  indeterminate,
  onChange,
  label,
  disabled,
  style
}) {
  const [inner, setInner] = useState(!!defaultChecked);
  const on = checked !== undefined ? checked : inner;
  const filled = on || indeterminate;
  const toggle = () => {
    if (disabled) return;
    setInner(!on);
    onChange && onChange(!on);
  };
  return /*#__PURE__*/React.createElement("label", {
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      cursor: disabled ? 'not-allowed' : 'pointer',
      opacity: disabled ? 0.5 : 1,
      font: '400 13px/1.5 var(--font-body)',
      color: 'var(--text-default)',
      ...style
    }
  }, /*#__PURE__*/React.createElement("span", {
    role: "checkbox",
    "aria-checked": indeterminate ? 'mixed' : on,
    tabIndex: disabled ? -1 : 0,
    onClick: e => {
      e.preventDefault();
      toggle();
    },
    onKeyDown: e => {
      if (e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    },
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      width: 16,
      height: 16,
      flexShrink: 0,
      boxSizing: 'border-box',
      borderRadius: 'var(--radius-xs)',
      border: '1px solid ' + (filled ? 'var(--brand-advance)' : 'var(--border-strong)'),
      background: filled ? 'var(--brand-advance)' : 'var(--surface-card)',
      color: 'var(--on-color-advance)',
      outline: 'none'
    }
  }, indeterminate ? /*#__PURE__*/React.createElement(__ds_scope.Icon, {
    name: "minus",
    size: 12
  }) : on ? /*#__PURE__*/React.createElement(__ds_scope.Icon, {
    name: "check",
    size: 12
  }) : null), label && /*#__PURE__*/React.createElement("span", {
    onClick: e => {
      e.preventDefault();
      toggle();
    }
  }, label));
}
Object.assign(__ds_scope, { Checkbox });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Checkbox.jsx", error: String((e && e.message) || e) }); }

// components/forms/Input.jsx
try { (() => {
function _extends() { return _extends = Object.assign ? Object.assign.bind() : function (n) { for (var e = 1; e < arguments.length; e++) { var t = arguments[e]; for (var r in t) ({}).hasOwnProperty.call(t, r) && (n[r] = t[r]); } return n; }, _extends.apply(null, arguments); }
const {
  useState,
  useId
} = React;
function Input({
  label,
  hint,
  error,
  icon,
  suffix,
  mono,
  compact,
  disabled,
  id,
  style,
  inputStyle,
  ...rest
}) {
  const auto = useId();
  const fid = id || auto;
  const [focus, setFocus] = useState(false);
  const bd = error ? 'var(--status-red)' : focus ? 'var(--brand-advance)' : 'var(--border-default)';
  return /*#__PURE__*/React.createElement(__ds_scope.Field, {
    label: label,
    hint: hint,
    error: error,
    htmlFor: fid,
    style: style
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      minWidth: 0,
      boxSizing: 'border-box',
      height: compact ? 32 : 'var(--input-height)',
      padding: '0 var(--space-3)',
      background: 'var(--surface-card)',
      border: '1px solid ' + bd,
      borderRadius: 'var(--radius-sm)',
      boxShadow: focus ? error ? '0 0 0 3px color-mix(in oklch, var(--status-red) 18%, transparent)' : 'var(--focus-ring-input)' : 'none',
      opacity: disabled ? 0.5 : 1,
      cursor: disabled ? 'not-allowed' : 'text',
      color: 'var(--text-muted)',
      transition: 'border-color var(--duration-fast) var(--ease-standard)'
    }
  }, icon && /*#__PURE__*/React.createElement(__ds_scope.Icon, {
    name: icon,
    size: 15
  }), /*#__PURE__*/React.createElement("input", _extends({
    id: fid,
    disabled: disabled,
    "aria-invalid": !!error
  }, rest, {
    onFocus: e => {
      setFocus(true);
      rest.onFocus && rest.onFocus(e);
    },
    onBlur: e => {
      setFocus(false);
      rest.onBlur && rest.onBlur(e);
    },
    style: {
      flex: 1,
      minWidth: 0,
      height: '100%',
      border: 0,
      outline: 'none',
      background: 'transparent',
      padding: 0,
      color: 'var(--text-default)',
      cursor: disabled ? 'not-allowed' : 'text',
      fontVariantNumeric: 'tabular-nums',
      font: mono ? '500 12px/1 var(--font-mono)' : '400 13px/1 var(--font-body)',
      ...inputStyle
    }
  })), suffix && /*#__PURE__*/React.createElement("span", {
    style: {
      font: '400 12px/1 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, suffix)));
}
Object.assign(__ds_scope, { Input });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Input.jsx", error: String((e && e.message) || e) }); }

// components/forms/Select.jsx
try { (() => {
const {
  useState,
  useRef,
  useEffect
} = React;
function Select({
  label,
  hint,
  error,
  options = [],
  value,
  defaultValue,
  onChange,
  placeholder = 'Select…',
  disabled,
  compact,
  style
}) {
  const norm = options.map(o => typeof o === 'object' ? o : {
    value: o,
    label: String(o)
  });
  const [inner, setInner] = useState(defaultValue);
  const cur = value !== undefined ? value : inner;
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const h = e => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const sel = norm.find(o => o.value === cur);
  const pick = o => {
    setInner(o.value);
    onChange && onChange(o.value);
    setOpen(false);
  };
  const bd = error ? 'var(--status-red)' : open ? 'var(--brand-advance)' : 'var(--border-default)';
  const h = compact ? 28 : 'var(--input-height)';
  return /*#__PURE__*/React.createElement(__ds_scope.Field, {
    label: label,
    hint: hint,
    error: error,
    style: style
  }, /*#__PURE__*/React.createElement("div", {
    ref: ref,
    style: {
      position: 'relative'
    }
  }, /*#__PURE__*/React.createElement("button", {
    type: "button",
    disabled: disabled,
    onClick: () => setOpen(o => !o),
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      width: '100%',
      height: h,
      padding: compact ? '0 var(--space-2)' : '0 var(--space-3)',
      boxSizing: 'border-box',
      background: 'var(--surface-card)',
      border: '1px solid ' + bd,
      borderRadius: 'var(--radius-sm)',
      boxShadow: open ? 'var(--focus-ring-input)' : 'none',
      font: '400 ' + (compact ? 12 : 13) + 'px/1 var(--font-body)',
      color: sel ? 'var(--text-default)' : 'var(--text-muted)',
      textAlign: 'left',
      cursor: disabled ? 'not-allowed' : 'pointer',
      opacity: disabled ? 0.5 : 1,
      outline: 'none'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap'
    }
  }, sel ? sel.label : placeholder), /*#__PURE__*/React.createElement(__ds_scope.Icon, {
    name: "chevron-down",
    size: 14,
    color: "var(--text-muted)"
  })), open && /*#__PURE__*/React.createElement("div", {
    role: "listbox",
    style: {
      position: 'absolute',
      zIndex: 20,
      top: 'calc(100% + 4px)',
      left: 0,
      minWidth: '100%',
      padding: 'var(--space-1)',
      background: 'var(--surface-card)',
      border: '1px solid var(--border-default)',
      borderRadius: 'var(--radius-md)',
      boxShadow: 'var(--shadow-menu)',
      maxHeight: 240,
      overflowY: 'auto',
      boxSizing: 'border-box'
    }
  }, norm.map((o, i) => /*#__PURE__*/React.createElement("div", {
    key: o.value,
    role: "option",
    "aria-selected": o.value === cur,
    onMouseEnter: () => setHi(i),
    onMouseLeave: () => setHi(-1),
    onClick: () => pick(o),
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      padding: '6px var(--space-2)',
      borderRadius: 'var(--radius-xs)',
      font: '400 13px/1.3 var(--font-body)',
      whiteSpace: 'nowrap',
      cursor: 'pointer',
      background: hi === i ? 'var(--surface-subtle)' : 'transparent',
      color: 'var(--text-default)',
      fontWeight: o.value === cur ? 500 : 400
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1
    }
  }, o.label), o.value === cur && /*#__PURE__*/React.createElement(__ds_scope.Icon, {
    name: "check",
    size: 14,
    color: "var(--text-on-tint)"
  }))))));
}
Object.assign(__ds_scope, { Select });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/forms/Select.jsx", error: String((e && e.message) || e) }); }

// components/data/DataTable.jsx
try { (() => {
const {
  useState,
  useMemo
} = React;
function DataTable({
  columns = [],
  rows = [],
  pageSizes = [10, 20, 50],
  defaultPageSize,
  maxHeight = 420,
  onRowClick,
  rowKey = 'id',
  emptyMessage = 'No records match these filters.',
  paginate = true,
  style
}) {
  const [size, setSize] = useState(defaultPageSize || pageSizes[0]);
  const [page, setPage] = useState(0);
  const [hover, setHover] = useState(null);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const p = Math.min(page, pages - 1);
  const view = useMemo(() => paginate ? rows.slice(p * size, p * size + size) : rows, [rows, p, size, paginate]);
  const th = {
    position: 'sticky',
    top: 0,
    zIndex: 1,
    background: 'var(--surface-card)',
    padding: 'var(--space-2) var(--space-4)',
    height: 36,
    boxSizing: 'border-box',
    borderBottom: '1px solid var(--border-default)',
    font: '500 12px/1.4 var(--font-body)',
    color: 'var(--text-muted)',
    whiteSpace: 'nowrap'
  };
  const from = rows.length ? p * size + 1 : 0,
    to = Math.min(rows.length, (p + 1) * size);
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      minWidth: 0,
      ...style
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      overflow: 'auto',
      maxHeight
    }
  }, /*#__PURE__*/React.createElement("table", {
    style: {
      width: '100%',
      borderCollapse: 'separate',
      borderSpacing: 0
    }
  }, /*#__PURE__*/React.createElement("thead", null, /*#__PURE__*/React.createElement("tr", null, columns.map(c => /*#__PURE__*/React.createElement("th", {
    key: c.key,
    style: {
      ...th,
      textAlign: c.align || 'left',
      width: c.width
    }
  }, c.label)))), /*#__PURE__*/React.createElement("tbody", null, view.length === 0 && /*#__PURE__*/React.createElement("tr", null, /*#__PURE__*/React.createElement("td", {
    colSpan: columns.length,
    style: {
      padding: 'var(--space-10) var(--space-4)',
      textAlign: 'center',
      color: 'var(--text-muted)',
      font: '400 13px/1.5 var(--font-body)'
    }
  }, emptyMessage)), view.map((r, i) => {
    const k = r[rowKey] != null ? r[rowKey] : i;
    const last = i === view.length - 1;
    return /*#__PURE__*/React.createElement("tr", {
      key: k,
      onMouseEnter: () => setHover(k),
      onMouseLeave: () => setHover(null),
      onClick: onRowClick ? () => onRowClick(r) : undefined,
      style: {
        background: hover === k ? 'var(--surface-hover)' : 'transparent',
        cursor: onRowClick ? 'pointer' : 'default'
      }
    }, columns.map(c => /*#__PURE__*/React.createElement("td", {
      key: c.key,
      style: {
        padding: '0 var(--space-4)',
        height: 'var(--row-height)',
        borderBottom: last && !paginate ? 0 : '1px solid var(--border-default)',
        textAlign: c.align || 'left',
        whiteSpace: 'nowrap',
        font: (c.mono ? '500' : '400') + ' 13px/1.4 var(--font-numeric)',
        fontVariantNumeric: 'tabular-nums',
        color: c.muted ? 'var(--text-muted)' : 'var(--text-default)'
      }
    }, c.render ? c.render(r[c.key], r) : r[c.key])));
  })))), paginate && /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)',
      padding: 'var(--space-3) var(--space-4)',
      font: '400 12px/1.4 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, /*#__PURE__*/React.createElement("span", null, "Rows"), /*#__PURE__*/React.createElement("div", {
    style: {
      width: 64
    }
  }, /*#__PURE__*/React.createElement(__ds_scope.Select, {
    compact: true,
    options: pageSizes,
    value: size,
    onChange: v => {
      setSize(v);
      setPage(0);
    }
  })), /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1,
      fontVariantNumeric: 'tabular-nums'
    }
  }, from, "\u2013", to, " of ", rows.length), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)'
    }
  }, /*#__PURE__*/React.createElement(__ds_scope.Button, {
    size: "sm",
    icon: "chevron-left",
    disabled: p === 0,
    onClick: () => setPage(p - 1)
  }, "Previous"), /*#__PURE__*/React.createElement("span", {
    style: {
      minWidth: 24,
      height: 28,
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 'var(--radius-sm)',
      background: 'var(--surface-subtle)',
      color: 'var(--text-default)',
      font: '600 12px/1 var(--font-body)'
    }
  }, p + 1), /*#__PURE__*/React.createElement(__ds_scope.Button, {
    size: "sm",
    iconRight: "chevron-right",
    disabled: p >= pages - 1,
    onClick: () => setPage(p + 1)
  }, "Next"))));
}
Object.assign(__ds_scope, { DataTable });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/data/DataTable.jsx", error: String((e && e.message) || e) }); }

// components/status/CountBadge.jsx
try { (() => {
const TONES = {
  red: ['var(--status-red)', 'var(--on-color-red)'],
  advance: ['var(--brand-advance)', 'var(--on-color-advance)'],
  commit: ['var(--brand-commit)', 'var(--on-color-commit)'],
  neutral: ['var(--surface-subtle)', 'var(--text-muted)']
};
function CountBadge({
  count = 0,
  max = 9,
  tone = 'red',
  style
}) {
  if (!count || count <= 0) return null;
  const [bg, fg] = TONES[tone] || TONES.red;
  return /*#__PURE__*/React.createElement("span", {
    "aria-label": count + ' items',
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: 18,
      height: 18,
      padding: '0 var(--space-1)',
      boxSizing: 'border-box',
      borderRadius: 'var(--radius-pill)',
      background: bg,
      color: fg,
      font: '600 10px/1 var(--font-body)',
      fontVariantNumeric: 'tabular-nums',
      ...style
    }
  }, count > max ? max + '+' : count);
}
Object.assign(__ds_scope, { CountBadge });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/status/CountBadge.jsx", error: String((e && e.message) || e) }); }

// components/status/StatusPill.jsx
try { (() => {
const TONES = {
  amber: ['var(--status-amber)', 'var(--on-color-amber)'],
  emerald: ['var(--status-emerald)', 'var(--on-color-emerald)'],
  red: ['var(--status-red)', 'var(--on-color-red)'],
  commit: ['var(--brand-commit)', 'var(--on-color-commit)'],
  sales: ['var(--brand-sales)', 'var(--on-color-sales)'],
  advance: ['var(--brand-advance)', 'var(--on-color-advance)'],
  neutral: ['var(--slate-500)', 'var(--white)']
};
function StatusPill({
  tone = 'neutral',
  solid,
  dot,
  children,
  style
}) {
  const [c, on] = TONES[tone] || TONES.neutral;
  const soft = {
    background: 'color-mix(in oklch, ' + c + ' 10%, var(--surface-card))',
    borderColor: 'transparent',
    color: tone === 'advance' ? 'var(--text-on-tint)' : 'color-mix(in oklch, ' + c + ' 78%, var(--text-default))'
  };
  const s = solid ? {
    background: c,
    borderColor: c,
    color: on
  } : soft;
  return /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      gap: 5,
      height: 20,
      padding: '0 var(--space-2)',
      boxSizing: 'border-box',
      border: '1px solid',
      borderRadius: 'var(--radius-pill)',
      font: '500 11px/1 var(--font-body)',
      whiteSpace: 'nowrap',
      ...s,
      ...style
    }
  }, dot && /*#__PURE__*/React.createElement("span", {
    style: {
      width: 5,
      height: 5,
      borderRadius: '50%',
      background: solid ? on : c
    }
  }), children);
}
Object.assign(__ds_scope, { StatusPill });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/status/StatusPill.jsx", error: String((e && e.message) || e) }); }

// components/surfaces/Card.jsx
try { (() => {
const SPINES = {
  commit: 'var(--brand-commit)',
  sales: 'var(--brand-sales)',
  advance: 'var(--brand-advance)',
  amber: 'var(--status-amber)',
  emerald: 'var(--status-emerald)',
  red: 'var(--status-red)'
};
function Card({
  title,
  subtitle,
  icon,
  actions,
  spine,
  footer,
  padding = 'var(--space-card)',
  children,
  style,
  bodyStyle
}) {
  return /*#__PURE__*/React.createElement("section", {
    style: {
      background: 'var(--surface-card)',
      border: '1px solid var(--border-default)',
      borderRadius: 'var(--radius-card)',
      overflow: 'hidden',
      borderTop: spine ? 'var(--spine-width) solid ' + (SPINES[spine] || spine) : undefined,
      display: 'flex',
      flexDirection: 'column',
      minWidth: 0,
      ...style
    }
  }, (title || actions) && /*#__PURE__*/React.createElement("header", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)',
      minHeight: 32,
      padding: 'var(--space-3) var(--space-4)',
      paddingBottom: 0
    }
  }, icon && /*#__PURE__*/React.createElement(__ds_scope.Icon, {
    name: icon,
    size: 16,
    color: "var(--text-muted)"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      minWidth: 0
    }
  }, title && /*#__PURE__*/React.createElement("h3", {
    style: {
      margin: 0,
      font: '600 14px/1.4 var(--font-display)',
      color: 'var(--text-default)'
    }
  }, title), subtitle && /*#__PURE__*/React.createElement("div", {
    style: {
      font: '400 12px/1.5 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, subtitle)), actions && /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 'var(--space-2)',
      alignItems: 'center',
      flexShrink: 0
    }
  }, actions)), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: padding,
      flex: 1,
      minWidth: 0,
      ...bodyStyle
    }
  }, children), footer && /*#__PURE__*/React.createElement("footer", {
    style: {
      display: 'flex',
      justifyContent: 'flex-end',
      gap: 'var(--space-2)',
      padding: 'var(--space-3) var(--space-4)',
      borderTop: '1px solid var(--border-default)'
    }
  }, footer));
}
Object.assign(__ds_scope, { Card });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/surfaces/Card.jsx", error: String((e && e.message) || e) }); }

// components/surfaces/Dialog.jsx
try { (() => {
const {
  useEffect
} = React;
function Dialog({
  open,
  title,
  description,
  onClose,
  footer,
  width = 480,
  children
}) {
  useEffect(() => {
    if (!open) return;
    const k = e => {
      if (e.key === 'Escape' && onClose) onClose();
    };
    document.addEventListener('keydown', k);
    return () => document.removeEventListener('keydown', k);
  }, [open, onClose]);
  if (!open) return null;
  return /*#__PURE__*/React.createElement("div", {
    onMouseDown: e => {
      if (e.target === e.currentTarget && onClose) onClose();
    },
    style: {
      position: 'fixed',
      inset: 0,
      zIndex: 100,
      background: 'var(--overlay)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 'var(--space-8)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    role: "dialog",
    "aria-modal": "true",
    "aria-label": typeof title === 'string' ? title : undefined,
    style: {
      width: '100%',
      maxWidth: width,
      background: 'var(--surface-card)',
      border: '1px solid var(--border-default)',
      borderRadius: 'var(--radius-lg)',
      boxShadow: 'var(--shadow-floating)',
      display: 'flex',
      flexDirection: 'column'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'flex-start',
      gap: 'var(--space-3)',
      padding: 'var(--space-5) var(--space-5) 0'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1
    }
  }, /*#__PURE__*/React.createElement("h2", {
    style: {
      margin: 0,
      font: '600 16px/1.4 var(--font-display)',
      color: 'var(--text-default)'
    }
  }, title), description && /*#__PURE__*/React.createElement("p", {
    style: {
      margin: 'var(--space-1) 0 0',
      font: '400 13px/1.5 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, description)), onClose && /*#__PURE__*/React.createElement(__ds_scope.IconButton, {
    icon: "x",
    label: "Close",
    variant: "ghost",
    onClick: onClose
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      padding: 'var(--space-5)'
    }
  }, children), footer && /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      justifyContent: 'flex-end',
      gap: 'var(--space-2)',
      padding: 'var(--space-3) var(--space-5)',
      borderTop: '1px solid var(--border-default)'
    }
  }, footer)));
}
Object.assign(__ds_scope, { Dialog });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/surfaces/Dialog.jsx", error: String((e && e.message) || e) }); }

// components/surfaces/StatTile.jsx
try { (() => {
const ACC = {
  advance: 'var(--brand-advance)',
  commit: 'var(--brand-commit)',
  sales: 'var(--brand-sales)',
  amber: 'var(--status-amber)',
  emerald: 'var(--status-emerald)',
  red: 'var(--status-red)',
  none: 'var(--border-strong)'
};
function StatTile({
  label,
  value,
  unit,
  delta,
  deltaTone,
  caption,
  accent = 'advance',
  children,
  style
}) {
  const up = typeof delta === 'string' ? !delta.trim().startsWith('-') : delta >= 0;
  const tone = deltaTone || (up ? 'emerald' : 'red');
  const c = tone === 'neutral' ? 'var(--slate-500)' : 'var(--status-' + tone + ')';
  return /*#__PURE__*/React.createElement("div", {
    style: {
      background: 'var(--surface-card)',
      border: '1px solid var(--border-default)',
      borderRadius: 'var(--radius-card)',
      padding: 'var(--space-4)',
      display: 'flex',
      flexDirection: 'column',
      gap: 'var(--space-2)',
      minWidth: 0,
      ...style
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      font: '500 12px/1.4 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      width: 3,
      height: 12,
      borderRadius: 2,
      background: ACC[accent] || accent,
      flexShrink: 0
    }
  }), label), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      flexWrap: 'wrap'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'inline-flex',
      alignItems: 'baseline',
      gap: 'var(--space-1)'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      font: '600 24px/1.2 var(--font-display)',
      letterSpacing: '-0.02em',
      color: 'var(--text-default)',
      fontVariantNumeric: 'tabular-nums'
    }
  }, value), unit && /*#__PURE__*/React.createElement("span", {
    style: {
      font: '500 12px/1 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, unit)), delta !== undefined && /*#__PURE__*/React.createElement("span", {
    style: {
      display: 'inline-flex',
      alignItems: 'center',
      height: 18,
      padding: '0 6px',
      borderRadius: 'var(--radius-pill)',
      whiteSpace: 'nowrap',
      background: 'color-mix(in oklch, ' + c + ' 10%, var(--surface-card))',
      color: 'color-mix(in oklch, ' + c + ' 80%, var(--text-default))',
      font: '500 11px/1 var(--font-body)',
      fontVariantNumeric: 'tabular-nums'
    }
  }, delta, caption ? ' ' + caption : ''), delta === undefined && caption && /*#__PURE__*/React.createElement("span", {
    style: {
      font: '400 11px/1.4 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, caption)), children);
}
Object.assign(__ds_scope, { StatTile });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/surfaces/StatTile.jsx", error: String((e && e.message) || e) }); }

// components/surfaces/Tooltip.jsx
try { (() => {
const {
  useState
} = React;
function Tooltip({
  content,
  placement = 'top',
  children
}) {
  const [show, setShow] = useState(false);
  const pos = placement === 'bottom' ? {
    top: 'calc(100% + 6px)'
  } : {
    bottom: 'calc(100% + 6px)'
  };
  return /*#__PURE__*/React.createElement("span", {
    style: {
      position: 'relative',
      display: 'inline-flex'
    },
    onMouseEnter: () => setShow(true),
    onMouseLeave: () => setShow(false),
    onFocus: () => setShow(true),
    onBlur: () => setShow(false)
  }, children, show && /*#__PURE__*/React.createElement("span", {
    role: "tooltip",
    style: {
      position: 'absolute',
      left: '50%',
      transform: 'translateX(-50%)',
      ...pos,
      zIndex: 50,
      padding: 'var(--space-1) var(--space-2)',
      background: 'var(--surface-ink)',
      color: 'var(--text-on-ink)',
      borderRadius: 'var(--radius-sm)',
      boxShadow: 'var(--shadow-floating)',
      font: '500 12px/1.5 var(--font-body)',
      whiteSpace: 'nowrap',
      pointerEvents: 'none'
    }
  }, content));
}
Object.assign(__ds_scope, { Tooltip });
})(); } catch (e) { __ds_ns.__errors.push({ path: "components/surfaces/Tooltip.jsx", error: String((e && e.message) || e) }); }

// ui_kits/workspace/Dashboard.jsx
try { (() => {
function Dashboard({
  onOpen
}) {
  const {
    StatTile,
    Card,
    LineChart,
    DonutChart,
    DataTable,
    StatusPill,
    Button,
    Input,
    Segmented,
    Icon
  } = window.INTECDesignSystem_131171;
  const K = window.KIT;
  const [range, setRange] = React.useState('1M');
  const Reminder = ({
    icon,
    tone,
    value,
    label,
    delta,
    note
  }) => /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)',
      padding: 'var(--space-3)',
      border: '1px solid var(--border-default)',
      borderRadius: 'var(--radius-md)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: 36,
      height: 36,
      borderRadius: 'var(--radius-md)',
      background: 'color-mix(in oklch, ' + tone + ' 10%, var(--surface-card))',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      flexShrink: 0
    }
  }, /*#__PURE__*/React.createElement(Icon, {
    name: icon,
    size: 17,
    color: tone
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      minWidth: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      font: '600 20px/1.2 var(--font-display)',
      letterSpacing: '-0.01em',
      fontVariantNumeric: 'tabular-nums'
    }
  }, value), /*#__PURE__*/React.createElement("div", {
    style: {
      font: '400 12px/1.4 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, label), /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 'var(--space-2)',
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      font: '400 11px/1 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, /*#__PURE__*/React.createElement(StatusPill, {
    tone: "emerald"
  }, delta), note)), /*#__PURE__*/React.createElement(Icon, {
    name: "chevron-right",
    size: 16,
    color: "var(--text-muted)"
  }));
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'repeat(4,minmax(0,1fr))',
      gap: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement(StatTile, {
    label: "Open orders",
    value: "128",
    delta: "+12%",
    caption: "last month",
    accent: "sales"
  }), /*#__PURE__*/React.createElement(StatTile, {
    label: "Revenue (MTD)",
    value: "Rp 4.82B",
    delta: "+6.1%",
    caption: "last month",
    accent: "advance"
  }), /*#__PURE__*/React.createElement(StatTile, {
    label: "Waiting approval",
    value: "14",
    delta: "+3",
    deltaTone: "amber",
    caption: "this week",
    accent: "amber"
  }), /*#__PURE__*/React.createElement(StatTile, {
    label: "Overdue",
    value: "7",
    delta: "-2",
    deltaTone: "emerald",
    caption: "since Monday",
    accent: "red"
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)',
      gap: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement(Card, {
    icon: "file-text",
    title: "Recent orders",
    padding: 0,
    bodyStyle: {
      paddingTop: 'var(--space-3)'
    },
    actions: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement("div", {
      style: {
        width: 180
      }
    }, /*#__PURE__*/React.createElement(Input, {
      compact: true,
      icon: "search",
      placeholder: "Search\u2026"
    })), /*#__PURE__*/React.createElement(Button, {
      size: "sm",
      variant: "ghost",
      onClick: () => onOpen(null)
    }, "See all"))
  }, /*#__PURE__*/React.createElement(DataTable, {
    paginate: false,
    maxHeight: 280,
    onRowClick: onOpen,
    rows: K.orders.slice(0, 5),
    columns: [{
      key: 'id',
      label: 'Order',
      mono: true
    }, {
      key: 'customer',
      label: 'Customer'
    }, {
      key: 'total',
      label: 'Total',
      align: 'right',
      mono: true,
      render: v => K.rp(v)
    }, {
      key: 'status',
      label: 'Status',
      render: s => /*#__PURE__*/React.createElement(StatusPill, {
        tone: s[1],
        dot: true
      }, s[0])
    }]
  })), /*#__PURE__*/React.createElement(Card, {
    icon: "calendar-clock",
    title: "Approvals and reminders"
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 'var(--space-3)'
    }
  }, /*#__PURE__*/React.createElement(Reminder, {
    icon: "circle-check",
    tone: "var(--brand-commit)",
    value: "14",
    label: "Orders waiting approval",
    delta: "+2.5%",
    note: "3 compared to last week"
  }), /*#__PURE__*/React.createElement(Reminder, {
    icon: "truck",
    tone: "var(--status-amber)",
    value: "9",
    label: "Deliveries due today",
    delta: "+1.2%",
    note: "2 compared to yesterday"
  })))), /*#__PURE__*/React.createElement(Card, {
    icon: "chart-no-axes-column",
    title: "Sales analysis",
    subtitle: "A quick overview of order value and mix across the group.",
    actions: /*#__PURE__*/React.createElement(Segmented, {
      options: ['7D', '2W', '1M', '6M', '1Y'],
      value: range,
      onChange: setRange
    })
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0,1.4fr) minmax(0,1fr)',
      gap: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      border: '1px solid var(--border-default)',
      borderRadius: 'var(--radius-md)',
      padding: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      font: '600 13px/1.4 var(--font-body)',
      marginBottom: 'var(--space-3)'
    }
  }, /*#__PURE__*/React.createElement(Icon, {
    name: "trending-up",
    size: 15,
    color: "var(--text-muted)"
  }), "Revenue ", /*#__PURE__*/React.createElement("span", {
    style: {
      fontWeight: 400,
      color: 'var(--text-muted)'
    }
  }, "\xB7 million IDR")), /*#__PURE__*/React.createElement(LineChart, {
    data: K.revenue,
    height: 200
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      border: '1px solid var(--border-default)',
      borderRadius: 'var(--radius-md)',
      padding: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      font: '600 13px/1.4 var(--font-body)',
      marginBottom: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement(Icon, {
    name: "chart-pie",
    size: 15,
    color: "var(--text-muted)"
  }), "Orders by category"), /*#__PURE__*/React.createElement(DonutChart, {
    size: 150,
    thickness: 20,
    centerLabel: "Orders",
    data: [{
      label: 'Solar panels',
      value: 201
    }, {
      label: 'Inverters',
      value: 54
    }, {
      label: 'Batteries',
      value: 38
    }, {
      label: 'Services',
      value: 22
    }]
  })))));
}
window.Dashboard = Dashboard;
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/workspace/Dashboard.jsx", error: String((e && e.message) || e) }); }

// ui_kits/workspace/OrderDetail.jsx
try { (() => {
function OrderDetail({
  order,
  onBack
}) {
  const {
    Card,
    DataTable,
    StatusPill,
    Button,
    Input,
    Select,
    Radio,
    Toggle,
    Dialog,
    IconButton
  } = window.INTECDesignSystem_131171;
  const K = window.KIT;
  const [status, setStatus] = React.useState(order.status[0] === 'Draft' ? ['Waiting approval', 'amber'] : order.status);
  const [refuse, setRefuse] = React.useState(false);
  const [saved, setSaved] = React.useState('');
  const sub = K.lines.reduce((a, l) => a + l.qty * l.price, 0);
  const tax = Math.round(sub * 0.11);
  const next = status[0] === 'Waiting approval' || status[0] === 'Overdue' ? {
    label: 'Approve order',
    icon: 'check',
    to: ['Approved', 'emerald']
  } : status[0] === 'Approved' ? {
    label: 'Send to warehouse',
    icon: 'send',
    to: ['Delivered', 'emerald']
  } : null;
  const save = k => {
    setSaved(k);
    setTimeout(() => setSaved(''), 1600);
  };
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)'
    }
  }, /*#__PURE__*/React.createElement(IconButton, {
    icon: "arrow-left",
    label: "Back to orders",
    onClick: onBack,
    size: 32
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1
    }
  }, /*#__PURE__*/React.createElement(PageHeader, {
    title: order.id,
    meta: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(StatusPill, {
      tone: status[1],
      dot: true
    }, status[0]), /*#__PURE__*/React.createElement("span", {
      style: {
        whiteSpace: 'nowrap'
      }
    }, order.customer), /*#__PURE__*/React.createElement("span", null, "\xB7"), /*#__PURE__*/React.createElement("span", {
      style: {
        whiteSpace: 'nowrap',
        fontVariantNumeric: 'tabular-nums'
      }
    }, order.date)),
    actions: /*#__PURE__*/React.createElement(React.Fragment, null, status[0] !== 'Refused' && status[0] !== 'Delivered' && /*#__PURE__*/React.createElement(Button, {
      onClick: () => setRefuse(true)
    }, "Refuse"), next && /*#__PURE__*/React.createElement(Button, {
      variant: "advance",
      icon: next.icon,
      onClick: () => setStatus(next.to)
    }, next.label))
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)',
      gap: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement(Card, {
    title: "Customer",
    subtitle: "Owned by Sales",
    spine: "sales",
    footer: /*#__PURE__*/React.createElement(React.Fragment, null, saved === 'c' && /*#__PURE__*/React.createElement("span", {
      style: {
        alignSelf: 'center',
        font: '400 12px var(--font-body)',
        color: 'var(--text-muted)'
      }
    }, "Saved"), /*#__PURE__*/React.createElement(Button, {
      variant: "commit",
      onClick: () => save('c')
    }, "Save"))
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)',
      gap: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement(Input, {
    label: "Customer",
    defaultValue: order.customer
  }), /*#__PURE__*/React.createElement(Input, {
    label: "PO reference",
    mono: true,
    defaultValue: "PO/ITG/1022/07"
  }), /*#__PURE__*/React.createElement(Input, {
    label: "Contact",
    defaultValue: "Rina Agustina"
  }), /*#__PURE__*/React.createElement(Select, {
    label: "Payment terms",
    options: ['Net 14', 'Net 30', 'Net 45', 'Cash on delivery'],
    defaultValue: "Net 30"
  }))), /*#__PURE__*/React.createElement(Card, {
    title: "Fulfilment",
    subtitle: "Owned by Ops",
    spine: "commit",
    footer: /*#__PURE__*/React.createElement(React.Fragment, null, saved === 'f' && /*#__PURE__*/React.createElement("span", {
      style: {
        alignSelf: 'center',
        font: '400 12px var(--font-body)',
        color: 'var(--text-muted)'
      }
    }, "Saved"), /*#__PURE__*/React.createElement(Button, {
      variant: "commit",
      onClick: () => save('f')
    }, "Save"))
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'minmax(0,1fr) minmax(0,1fr)',
      gap: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement(Select, {
    label: "Warehouse",
    options: ['Jakarta DC', 'Surabaya DC', 'Medan DC'],
    defaultValue: "Jakarta DC"
  }), /*#__PURE__*/React.createElement(Input, {
    label: "Ship date",
    mono: true,
    defaultValue: "2026-10-24"
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      gridColumn: '1 / -1',
      display: 'flex',
      flexDirection: 'column',
      gap: 'var(--space-2)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      font: '500 12px/1.4 var(--font-body)',
      color: 'var(--text-default)'
    }
  }, "Delivery"), /*#__PURE__*/React.createElement(Radio, {
    name: "Delivery",
    direction: "row",
    options: ['Pickup', 'Courier', 'Freight'],
    defaultValue: "Freight"
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      gridColumn: '1 / -1'
    }
  }, /*#__PURE__*/React.createElement(Toggle, {
    label: "Notify customer on dispatch",
    defaultChecked: true
  }))))), /*#__PURE__*/React.createElement(Card, {
    title: "Lines",
    padding: 0,
    bodyStyle: {
      paddingTop: 'var(--space-3)'
    }
  }, /*#__PURE__*/React.createElement(DataTable, {
    paginate: false,
    rows: K.lines,
    columns: [{
      key: 'sku',
      label: 'SKU',
      mono: true
    }, {
      key: 'item',
      label: 'Item'
    }, {
      key: 'qty',
      label: 'Qty',
      align: 'right',
      mono: true
    }, {
      key: 'price',
      label: 'Unit price',
      align: 'right',
      mono: true,
      render: v => K.rp(v)
    }, {
      key: 'amt',
      label: 'Amount',
      align: 'right',
      mono: true,
      render: (_, r) => K.rp(r.qty * r.price)
    }]
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'grid',
      gridTemplateColumns: 'auto auto',
      justifyContent: 'end',
      gap: 'var(--space-1) var(--space-8)',
      padding: 'var(--space-4)',
      borderTop: '1px solid var(--border-default)',
      font: '400 13px/1.5 var(--font-body)'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      color: 'var(--text-muted)'
    }
  }, "Subtotal"), /*#__PURE__*/React.createElement("span", {
    style: {
      fontVariantNumeric: 'tabular-nums',
      textAlign: 'right'
    }
  }, K.rp(sub)), /*#__PURE__*/React.createElement("span", {
    style: {
      color: 'var(--text-muted)'
    }
  }, "VAT 11%"), /*#__PURE__*/React.createElement("span", {
    style: {
      fontVariantNumeric: 'tabular-nums',
      textAlign: 'right'
    }
  }, K.rp(tax)), /*#__PURE__*/React.createElement("span", {
    style: {
      fontWeight: 600
    }
  }, "Total"), /*#__PURE__*/React.createElement("span", {
    style: {
      fontVariantNumeric: 'tabular-nums',
      fontWeight: 600,
      textAlign: 'right'
    }
  }, K.rp(sub + tax)))), /*#__PURE__*/React.createElement(Dialog, {
    open: refuse,
    onClose: () => setRefuse(false),
    title: "Refuse this order?",
    description: "The customer is notified and the order is closed. This cannot be undone.",
    footer: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(Button, {
      onClick: () => setRefuse(false)
    }, "Cancel"), /*#__PURE__*/React.createElement(Button, {
      variant: "destructive",
      onClick: () => {
        setStatus(['Refused', 'red']);
        setRefuse(false);
      }
    }, "Refuse order"))
  }, /*#__PURE__*/React.createElement(Input, {
    label: "Reason",
    placeholder: "e.g. Credit limit exceeded"
  })));
}
window.OrderDetail = OrderDetail;
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/workspace/OrderDetail.jsx", error: String((e && e.message) || e) }); }

// ui_kits/workspace/OrdersList.jsx
try { (() => {
function OrdersList({
  onOpen
}) {
  const {
    Card,
    DataTable,
    StatusPill,
    Button,
    Input,
    Select,
    Checkbox
  } = window.INTECDesignSystem_131171;
  const K = window.KIT;
  const [q, setQ] = React.useState('');
  const [s, setS] = React.useState('All statuses');
  const [mine, setMine] = React.useState(false);
  const rows = K.orders.filter(r => (s === 'All statuses' || r.status[0] === s) && (!q || (r.id + r.customer).toLowerCase().includes(q.toLowerCase())) && (!mine || r.owner === 'Sales'));
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 'var(--space-4)'
    }
  }, /*#__PURE__*/React.createElement(PageHeader, {
    title: "Sales orders",
    meta: /*#__PURE__*/React.createElement("span", {
      style: {
        whiteSpace: 'nowrap'
      }
    }, K.orders.length, " orders"),
    actions: /*#__PURE__*/React.createElement(React.Fragment, null, /*#__PURE__*/React.createElement(Button, {
      icon: "download"
    }, "Export"), /*#__PURE__*/React.createElement(Button, {
      variant: "secondary",
      icon: "plus"
    }, "New order"))
  }), /*#__PURE__*/React.createElement(Card, {
    padding: 0
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)',
      padding: 'var(--space-3) var(--space-4)',
      borderBottom: '1px solid var(--border-default)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: 260
    }
  }, /*#__PURE__*/React.createElement(Input, {
    compact: true,
    icon: "search",
    placeholder: "Order no. or customer",
    value: q,
    onChange: e => setQ(e.target.value)
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      width: 180
    }
  }, /*#__PURE__*/React.createElement(Select, {
    compact: true,
    options: ['All statuses', 'Draft', 'Waiting approval', 'Approved', 'Overdue', 'Delivered'],
    value: s,
    onChange: setS
  })), /*#__PURE__*/React.createElement(Checkbox, {
    label: "Sales-owned only",
    checked: mine,
    onChange: setMine
  })), /*#__PURE__*/React.createElement(DataTable, {
    maxHeight: 480,
    onRowClick: onOpen,
    rows: rows,
    emptyMessage: 'No orders match these filters. Clear the search or status filter to see all ' + K.orders.length + ' orders.',
    columns: [{
      key: 'id',
      label: 'Order',
      mono: true
    }, {
      key: 'customer',
      label: 'Customer'
    }, {
      key: 'owner',
      label: 'Owner',
      render: o => /*#__PURE__*/React.createElement(StatusPill, {
        tone: o === 'Sales' ? 'sales' : 'commit'
      }, o)
    }, {
      key: 'date',
      label: 'Date',
      mono: true,
      muted: true
    }, {
      key: 'qty',
      label: 'Qty',
      align: 'right',
      mono: true,
      render: v => v.toLocaleString('en-US')
    }, {
      key: 'total',
      label: 'Total',
      align: 'right',
      mono: true,
      render: v => K.rp(v)
    }, {
      key: 'status',
      label: 'Status',
      render: x => /*#__PURE__*/React.createElement(StatusPill, {
        tone: x[1],
        dot: true
      }, x[0])
    }]
  })));
}
window.OrdersList = OrdersList;
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/workspace/OrdersList.jsx", error: String((e && e.message) || e) }); }

// ui_kits/workspace/Shell.jsx
try { (() => {
const {
  Icon,
  CountBadge,
  Input,
  IconButton
} = window.INTECDesignSystem_131171;
const NAV = [{
  id: 'dashboard',
  label: 'Overview',
  icon: 'layout-grid'
}, {
  id: 'orders',
  label: 'Sales orders',
  icon: 'file-text',
  count: 6
}, {
  id: 'approvals',
  label: 'Approvals',
  icon: 'circle-check',
  count: 14
}, {
  id: 'inventory',
  label: 'Inventory',
  icon: 'package'
}, {
  id: 'deliveries',
  label: 'Deliveries',
  icon: 'truck'
}, {
  id: 'customers',
  label: 'Customers',
  icon: 'users'
}, {
  id: 'reports',
  label: 'Reports',
  icon: 'chart-no-axes-column'
}];
function NavItem({
  item,
  active,
  onClick
}) {
  const [h, setH] = React.useState(false);
  return /*#__PURE__*/React.createElement("button", {
    onClick: onClick,
    onMouseEnter: () => setH(true),
    onMouseLeave: () => setH(false),
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)',
      width: '100%',
      height: 32,
      padding: '0 var(--space-2)',
      border: 0,
      borderRadius: 'var(--radius-sm)',
      cursor: 'pointer',
      textAlign: 'left',
      background: active || h ? 'var(--surface-subtle)' : 'transparent',
      color: active ? 'var(--text-default)' : 'var(--slate-600)',
      font: (active ? '600' : '500') + ' 13px/1 var(--font-body)',
      transition: 'background var(--duration-fast) var(--ease-standard)'
    }
  }, /*#__PURE__*/React.createElement(Icon, {
    name: item.icon,
    size: 16,
    color: active ? 'var(--text-on-tint)' : 'var(--text-muted)'
  }), /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1
    }
  }, item.label), /*#__PURE__*/React.createElement(CountBadge, {
    count: item.count,
    tone: "neutral"
  }));
}
const navLabel = {
  font: '500 11px/1 var(--font-body)',
  color: 'var(--text-muted)',
  padding: 'var(--space-2) var(--space-2) var(--space-1)'
};
function Sidebar({
  page,
  onNav
}) {
  return /*#__PURE__*/React.createElement("aside", {
    style: {
      width: 224,
      flexShrink: 0,
      background: 'var(--surface-card)',
      borderRight: '1px solid var(--border-default)',
      display: 'flex',
      flexDirection: 'column',
      padding: '0 var(--space-3)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      height: 56,
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      padding: '0 var(--space-2)'
    }
  }, /*#__PURE__*/React.createElement("span", {
    style: {
      font: '700 17px/1 var(--font-display)',
      letterSpacing: '-0.02em'
    }
  }, "INTEC"), /*#__PURE__*/React.createElement("span", {
    style: {
      flex: 1
    }
  }), /*#__PURE__*/React.createElement(Icon, {
    name: "chevrons-up-down",
    size: 14,
    color: "var(--text-muted)"
  })), /*#__PURE__*/React.createElement("nav", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 2,
      paddingTop: 'var(--space-2)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: navLabel
  }, "Main"), NAV.map(n => /*#__PURE__*/React.createElement(NavItem, {
    key: n.id,
    item: n,
    active: page === n.id || page === 'detail' && n.id === 'orders',
    onClick: () => onNav(n.id)
  }))), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      flexDirection: 'column',
      gap: 2,
      paddingBottom: 'var(--space-3)'
    }
  }, /*#__PURE__*/React.createElement(NavItem, {
    item: {
      label: 'Settings',
      icon: 'settings'
    },
    onClick: () => {}
  }), /*#__PURE__*/React.createElement(NavItem, {
    item: {
      label: 'Help & support',
      icon: 'life-buoy'
    },
    onClick: () => {}
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      padding: 'var(--space-3) var(--space-1)',
      borderTop: '1px solid var(--border-default)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      width: 32,
      height: 32,
      borderRadius: 'var(--radius-pill)',
      background: 'var(--surface-subtle)',
      color: 'var(--slate-700)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      font: '600 12px/1 var(--font-body)',
      flexShrink: 0
    }
  }, "RA"), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      minWidth: 0
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      font: '600 13px/1.3 var(--font-body)'
    }
  }, "Rina Agustina"), /*#__PURE__*/React.createElement("div", {
    style: {
      font: '400 11px/1.3 var(--font-body)',
      color: 'var(--text-muted)',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap'
    }
  }, "rina@integragroup.co.id")), /*#__PURE__*/React.createElement(Icon, {
    name: "chevron-right",
    size: 14,
    color: "var(--text-muted)"
  })));
}
function Topbar({
  crumbs
}) {
  return /*#__PURE__*/React.createElement("header", {
    style: {
      height: 56,
      flexShrink: 0,
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      padding: '0 var(--space-6)',
      background: 'var(--surface-card)',
      borderBottom: '1px solid var(--border-default)'
    }
  }, /*#__PURE__*/React.createElement(IconButton, {
    icon: "panel-left",
    label: "Toggle sidebar",
    variant: "ghost",
    size: 32
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      width: 1,
      height: 16,
      background: 'var(--border-default)',
      margin: '0 var(--space-1)'
    }
  }), /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      minWidth: 0,
      overflow: 'hidden',
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-2)',
      font: '400 13px/1 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, crumbs.map((c, i) => {
    const last = i === crumbs.length - 1;
    return /*#__PURE__*/React.createElement(React.Fragment, {
      key: i
    }, i > 0 && /*#__PURE__*/React.createElement(Icon, {
      name: "chevron-right",
      size: 13
    }), /*#__PURE__*/React.createElement("span", {
      style: {
        whiteSpace: 'nowrap',
        flexShrink: last ? 1 : 0,
        minWidth: last ? 0 : undefined,
        overflow: last ? 'hidden' : undefined,
        textOverflow: last ? 'ellipsis' : undefined,
        color: last ? 'var(--text-default)' : undefined,
        fontWeight: last ? 600 : 400
      }
    }, c));
  })), /*#__PURE__*/React.createElement("div", {
    style: {
      width: 240,
      minWidth: 120,
      flexShrink: 1
    }
  }, /*#__PURE__*/React.createElement(Input, {
    compact: true,
    icon: "search",
    placeholder: "Search anything\u2026"
  })), /*#__PURE__*/React.createElement(IconButton, {
    icon: "bell",
    label: "Notifications",
    variant: "ghost",
    size: 32
  }));
}
function PageHeader({
  title,
  meta,
  actions
}) {
  return /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      alignItems: 'center',
      gap: 'var(--space-3)'
    }
  }, /*#__PURE__*/React.createElement("div", {
    style: {
      flex: 1,
      minWidth: 0
    }
  }, /*#__PURE__*/React.createElement("h1", {
    style: {
      margin: 0,
      font: '600 20px/1.3 var(--font-display)',
      letterSpacing: '-0.01em'
    }
  }, title), meta && /*#__PURE__*/React.createElement("div", {
    style: {
      marginTop: 2,
      display: 'flex',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 'var(--space-2)',
      font: '400 12px/1.5 var(--font-body)',
      color: 'var(--text-muted)'
    }
  }, meta)), actions && /*#__PURE__*/React.createElement("div", {
    style: {
      display: 'flex',
      gap: 'var(--space-2)',
      flexShrink: 0
    }
  }, actions));
}
Object.assign(window, {
  Sidebar,
  Topbar,
  PageHeader
});
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/workspace/Shell.jsx", error: String((e && e.message) || e) }); }

// ui_kits/workspace/data.js
try { (() => {
(function () {
  const cust = ['PT Sinar Jaya Abadi', 'CV Maju Bersama', 'PT Arta Niaga', 'PT Karya Prima', 'UD Sentosa Makmur', 'PT Lintas Nusantara'];
  const st = [['Waiting approval', 'amber'], ['Approved', 'emerald'], ['Overdue', 'red'], ['Draft', 'neutral'], ['Delivered', 'emerald']];
  const rows = Array.from({
    length: 43
  }, (_, i) => {
    const t = (i * 7919 % 90000 + 1200) * 1000;
    return {
      id: 'SO-2026-' + String(142 + i).padStart(5, '0'),
      customer: cust[i % 6],
      owner: i % 3 ? 'Sales' : 'Ops',
      date: '2026-10-' + String(22 - i % 20).padStart(2, '0'),
      qty: i * 137 % 2000 + 12,
      total: t,
      status: st[i % 5]
    };
  });
  const rp = v => 'Rp ' + v.toLocaleString('id-ID');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct'];
  window.KIT = {
    orders: rows,
    rp,
    revenue: months.map((l, i) => ({
      label: l,
      value: [312, 348, 330, 402, 428, 391, 455, 470, 502, 536][i]
    })),
    volume: months.map((l, i) => ({
      label: l,
      value: [42, 51, 47, 58, 63, 55, 71, 68, 77, 82][i]
    })),
    lines: [{
      id: 1,
      sku: 'ITG-PV-0450',
      item: 'Solar panel 450W mono',
      qty: 24,
      price: 2850000
    }, {
      id: 2,
      sku: 'ITG-INV-5K',
      item: 'Hybrid inverter 5kW',
      qty: 4,
      price: 14200000
    }, {
      id: 3,
      sku: 'ITG-BAT-10',
      item: 'LFP battery 10kWh',
      qty: 2,
      price: 38500000
    }, {
      id: 4,
      sku: 'ITG-MNT-R',
      item: 'Roof mounting kit',
      qty: 24,
      price: 415000
    }]
  };
})();
})(); } catch (e) { __ds_ns.__errors.push({ path: "ui_kits/workspace/data.js", error: String((e && e.message) || e) }); }

__ds_ns.Button = __ds_scope.Button;

__ds_ns.IconButton = __ds_scope.IconButton;

__ds_ns.BarChart = __ds_scope.BarChart;

__ds_ns.DonutChart = __ds_scope.DonutChart;

__ds_ns.LineChart = __ds_scope.LineChart;

__ds_ns.ProgressRing = __ds_scope.ProgressRing;

__ds_ns.Sparkline = __ds_scope.Sparkline;

__ds_ns.CATEGORICAL = __ds_scope.CATEGORICAL;

__ds_ns.ChartTip = __ds_scope.ChartTip;

__ds_ns.DataTable = __ds_scope.DataTable;

__ds_ns.Checkbox = __ds_scope.Checkbox;

__ds_ns.Field = __ds_scope.Field;

__ds_ns.Input = __ds_scope.Input;

__ds_ns.Radio = __ds_scope.Radio;

__ds_ns.Segmented = __ds_scope.Segmented;

__ds_ns.Select = __ds_scope.Select;

__ds_ns.Toggle = __ds_scope.Toggle;

__ds_ns.Icon = __ds_scope.Icon;

__ds_ns.CountBadge = __ds_scope.CountBadge;

__ds_ns.StatusPill = __ds_scope.StatusPill;

__ds_ns.Card = __ds_scope.Card;

__ds_ns.Dialog = __ds_scope.Dialog;

__ds_ns.StatTile = __ds_scope.StatTile;

__ds_ns.Tooltip = __ds_scope.Tooltip;

})();
