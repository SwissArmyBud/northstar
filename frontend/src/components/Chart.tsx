import { useEffect, useRef, useState } from "preact/hooks";
import * as echarts from "echarts/core";
import { LineChart, BarChart } from "echarts/charts";
import { GridComponent, TooltipComponent, MarkPointComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import { escapeHtml, toPlot } from "../format";

echarts.use([LineChart, BarChart, GridComponent, TooltipComponent, MarkPointComponent, SVGRenderer]);

interface Props {
  kind: "line" | "column";
  /** Category labels along x (already formatted for display); also the tooltip/table label per point. */
  labels: string[];
  /**
   * ISO dates (YYYY-MM-DD), one per value. Line charts only: plots on a time axis so points sit at
   * their real dates (uneven gaps stay uneven) instead of evenly spaced categories.
   */
  dates?: string[];
  /** Exact decimal strings; converted to numbers for plotting only. */
  values: string[];
  /** What one value is, e.g. "Reported value". Shown in tooltip and table header. */
  seriesName: string;
  /** Exact display formatter for a value. */
  format: (value: string) => string;
  /** Compact formatter for axis ticks. */
  axisFormat?: (n: number) => string;
  /** Label the final point (line end). */
  labelEnd?: boolean;
  /** Show the collapsible "Table view" under the chart (default true). */
  tableView?: boolean;
  /**
   * Extra line series on the same axis and scale (e.g. benchmarks rebased to the main series).
   * null = no value for that label (drawn as a gap). `detail` adds a muted note per point in the tooltip.
   */
  extraSeries?: { name: string; values: (string | null)[]; detail?: (i: number) => string | null }[];
  /**
   * Line charts: ringed points on the main series (e.g. statement as-of dates on a daily close line).
   * `index` is the point; `tip` is an extra tooltip line for it. `name` labels them in the key.
   */
  marks?: { name: string; points: { index: number; tip: string }[] };
  /** Called with the hovered point's index (null when the pointer leaves), to drive another chart. */
  onHoverIndex?: (i: number | null) => void;
  /** Highlight this point and show its tooltip, as if hovered (driven by another chart); null clears. */
  highlightIndex?: number | null;
  ariaLabel: string;
}

const DENSE_POINTS = 40;

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function useColorScheme() {
  const mq = window.matchMedia("(prefers-color-scheme: dark)");
  const [dark, setDark] = useState(mq.matches);
  useEffect(() => {
    const on = () => setDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return dark;
}

export function compactMoney(n: number): string {
  const abs = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (abs >= 1e6) return `${sign}$${+(abs / 1e6).toFixed(1)}M`;
  if (abs >= 1e4) return `${sign}$${+(abs / 1e3).toFixed(1)}K`;
  return `${sign}$${abs.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

const EXTRA_COLORS = ["--series-2", "--series-3", "--series-4"];

// ECharts places time-axis ticks at local midnight, so dates are plotted at local midnight too
// (a UTC-midnight point would sit hours off its tick).
const localDay = (iso: string) => new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10))).getTime();
const DAY_MS = 86_400_000;
const tickDate = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export function Chart({
  kind,
  labels,
  values,
  seriesName,
  format,
  axisFormat = compactMoney,
  labelEnd,
  tableView = true,
  extraSeries = [],
  dates,
  marks,
  onHoverIndex,
  highlightIndex = null,
  ariaLabel,
}: Props) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts | null>(null);
  const dark = useColorScheme();
  const hoverCb = useRef(onHoverIndex);
  hoverCb.current = onHoverIndex;
  const xsRef = useRef<number[] | null>(null);
  const lastHover = useRef<number | null>(null);
  const markSeriesIndex = 1 + extraSeries.length; // main, extras, then marks
  // Callers build these arrays inline, so they're new on every render. Redraw only when the content
  // changes: a redraw resets the chart, which would drop a tooltip the user is looking at.
  const optionKey = JSON.stringify([kind, labels, values, dates ?? null, seriesName, labelEnd ?? false, extraSeries.map((x) => [x.name, x.values]), marks ?? null]);

  useEffect(() => {
    if (!el.current) return;
    const c = echarts.init(el.current, undefined, { renderer: "svg" });
    chart.current = c;
    const report = (i: number | null) => {
      if (i === lastHover.current) return;
      lastHover.current = i;
      hoverCb.current?.(i);
    };
    // The axis pointer moves on hover; its value is the category index, or a timestamp on a time axis.
    c.on("updateAxisPointer", (e: unknown) => {
      const v = (e as { axesInfo?: { axisDim: string; value: number }[] }).axesInfo?.find((a) => a.axisDim === "x")?.value;
      if (v == null) return report(null);
      const xs = xsRef.current;
      if (!xs) return report(Math.round(v));
      let best = 0;
      for (let k = 1; k < xs.length; k++) if (Math.abs(xs[k] - v) < Math.abs(xs[best] - v)) best = k;
      report(best);
    });
    c.on("globalout", () => report(null));
    const ro = new ResizeObserver(() => c.resize());
    ro.observe(el.current);
    return () => {
      ro.disconnect();
      c.dispose();
    };
  }, []);

  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    const color = css("--series-1");
    const surface = css("--surface-1");
    const text = css("--text-primary");
    const text2 = css("--text-secondary");
    const grid = css("--grid");
    const axis = css("--axis");

    const extraColors = extraSeries.map((_, k) => css(EXTRA_COLORS[k % EXTRA_COLORS.length]));
    const tipRow = (c: string, value: string, name: string, detail?: string | null) =>
      `<div style="display:flex;align-items:center;gap:6px;margin-top:2px">` +
      `<span style="display:inline-block;width:12px;height:2px;background:${c}"></span>` +
      `<strong style="color:${text}">${escapeHtml(value)}</strong>` +
      `<span style="color:${text2}">${escapeHtml(name)}${detail ? ` · ${escapeHtml(detail)}` : ""}</span></div>`;
    const markAt = new Map((kind === "line" && marks ? marks.points : []).map((m) => [m.index, m]));
    const ringSwatch = `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;border:2px solid ${color};box-sizing:border-box"></span>`;
    const tooltipHtml = (i: number) =>
      `<div style="font-family:system-ui,sans-serif;font-size:12px">` +
      `<div style="color:${text2};margin-bottom:4px">${escapeHtml(labels[i])}</div>` +
      tipRow(color, format(values[i]), seriesName) +
      (markAt.has(i)
        ? `<div style="display:flex;align-items:center;gap:6px;margin-top:2px">${ringSwatch}<span style="color:${text2}">${escapeHtml(markAt.get(i)!.tip)}</span></div>`
        : "") +
      extraSeries
        .map((s, k) => tipRow(extraColors[k], s.values[i] == null ? "—" : format(s.values[i]!), s.name, s.values[i] == null ? "no close" : s.detail?.(i)))
        .join("") +
      `</div>`;

    const last = values.length - 1;
    const timeAxis = kind === "line" && dates != null && dates.length === values.length && values.length > 0;
    const xs = timeAxis ? dates!.map(localDay) : null;
    xsRef.current = xs;
    // On a time axis each point is an [x, y] pair; on a category axis just y.
    const point = (i: number, y: number | null) => (xs ? [xs[i], y] : y);
    const data = values.map((v, i) => ({
      value: toPlot(v),
      label:
        labelEnd && i === last
          ? { show: true, position: "top" as const, color: text, formatter: () => format(v), fontSize: 12 }
          : undefined,
    }));

    c.setOption(
      {
        animation: false,
        backgroundColor: "transparent",
        // extra right room so an end label on the last point is not clipped
        grid: { left: 8, right: labelEnd && kind === "line" ? 72 : 24, top: 28, bottom: 8, containLabel: true },
        tooltip: {
          trigger: kind === "line" ? "axis" : "item",
          axisPointer: kind === "line" ? { type: "line", lineStyle: { color: axis, width: 1, type: "solid" } } : undefined,
          backgroundColor: surface,
          borderColor: grid,
          textStyle: { color: text },
          formatter: (p: unknown) => {
            const items = (Array.isArray(p) ? p : [p]) as { seriesIndex: number; dataIndex: number }[];
            const main = items.find((x) => x.seriesIndex !== markSeriesIndex);
            // only the ring was hit: its dataIndex is the mark's position, not the point's
            const i = main ? main.dataIndex : marks!.points[items[0].dataIndex].index;
            return tooltipHtml(i);
          },
        },
        xAxis: xs
          ? {
              type: "time",
              // the axis spans exactly first → last statement; the grid's right margin keeps room for the end label
              min: xs[0],
              max: xs[xs.length - 1],
              minInterval: DAY_MS,
              axisLine: { lineStyle: { color: axis } },
              axisTick: { show: false },
              splitLine: { show: false },
              axisLabel: { color: text2, fontSize: 11, hideOverlap: true, formatter: (ms: number) => tickDate(ms) },
            }
          : {
              type: "category",
              data: labels,
              boundaryGap: kind === "column",
              axisLine: { lineStyle: { color: axis } },
              axisTick: { show: false },
              axisLabel: { color: text2, fontSize: 11 },
            },
        yAxis: {
          type: "value",
          scale: kind === "line", // lines may float; columns grow from zero
          splitLine: { lineStyle: { color: grid, width: 1, type: "solid" } },
          axisLabel: { color: text2, fontSize: 11, formatter: axisFormat },
        },
        series: [
          kind === "line"
            ? {
                type: "line" as const,
                name: seriesName,
                data: values.map((v, i) => point(i, toPlot(v))),
                lineStyle: { width: 2, color, cap: "round", join: "round" },
                itemStyle: { color, borderColor: surface, borderWidth: 2 },
                symbol: "circle",
                symbolSize: 10, // 8px dot + 2px surface ring
                // Dense series: no per-point dots (they'd be sampled arbitrarily); the end point is marked below.
                showSymbol: values.length <= DENSE_POINTS,
                // no area wash: the y-axis floats, so a fill would imply a zero baseline
                emphasis: { scale: 1.2 },
                markPoint:
                  labelEnd && last >= 0
                    ? {
                        symbol: "circle",
                        symbolSize: 10,
                        itemStyle: { color, borderColor: surface, borderWidth: 2 },
                        label: { show: true, position: "top", color: text, fontSize: 12, formatter: () => format(values[last]) },
                        data: [{ coord: [xs ? xs[last] : last, toPlot(values[last])] }],
                        silent: true,
                      }
                    : undefined,
              }
            : {
                type: "bar" as const,
                name: seriesName,
                data,
                barMaxWidth: 24,
                itemStyle: { color, borderRadius: [4, 4, 0, 0] },
                emphasis: { itemStyle: { opacity: 0.85 } },
              },
          ...(kind === "line"
            ? extraSeries.map((s, k) => ({
                type: "line" as const,
                name: s.name,
                data: s.values.map((v, i) => point(i, v == null ? null : toPlot(v))),
                connectNulls: false, // a missing close is a gap, never a straight line across
                lineStyle: { width: 2, color: extraColors[k], cap: "round" as const, join: "round" as const },
                itemStyle: { color: extraColors[k], borderColor: surface, borderWidth: 2 },
                symbol: "circle",
                symbolSize: 8,
                showSymbol: values.length <= DENSE_POINTS,
                z: 1, // the main series stays on top
              }))
            : []),
          ...(kind === "line" && marks
            ? [
                {
                  type: "scatter" as const,
                  name: marks.name,
                  data: marks.points.map((m) => point(m.index, toPlot(values[m.index]))),
                  // hollow ring: reads as "a marked point on this line", not another series
                  symbol: "circle",
                  symbolSize: 10,
                  itemStyle: { color: surface, borderColor: color, borderWidth: 2 },
                  emphasis: { scale: 1.6, itemStyle: { color, borderColor: surface, borderWidth: 2 } },
                  z: 3,
                },
              ]
            : []),
        ],
      },
      true,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [optionKey, dark]);

  // Driven hover from another chart: the crosshair line and an enlarged ring, no tooltip text box
  // (the hovered chart already shows the numbers). Direct hover here still shows the tooltip.
  const driven = highlightIndex != null && highlightIndex >= 0 && highlightIndex < values.length;
  const wasDriven = useRef(false);
  useEffect(() => {
    const c = chart.current;
    if (!c) return;
    if (!driven && !wasDriven.current) return; // nothing to undo; don't disturb a direct hover
    c.dispatchAction({ type: "downplay", seriesIndex: markSeriesIndex });
    if (!driven) {
      wasDriven.current = false;
      c.dispatchAction({ type: "hideTip" });
      c.setOption({ tooltip: { showContent: true } });
      return;
    }
    wasDriven.current = true;
    c.setOption({ tooltip: { showContent: false } });
    c.dispatchAction({ type: "showTip", seriesIndex: 0, dataIndex: highlightIndex });
    const m = marks?.points.findIndex((p) => p.index === highlightIndex) ?? -1;
    if (m >= 0) c.dispatchAction({ type: "highlight", seriesIndex: markSeriesIndex, dataIndex: m });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightIndex, optionKey]);

  return (
    <div>
      {(extraSeries.length > 0 || (kind === "line" && marks)) && (
        <div class="chart-key" aria-hidden="true">
          <span class="primary">
            <i style={{ background: "var(--series-1)" }} />
            {seriesName}
          </span>
          {kind === "line" && marks && (
            <span>
              <i class="ring" />
              {marks.name}
            </span>
          )}
          {extraSeries.map((s, k) => (
            <span key={s.name}>
              <i style={{ background: `var(${EXTRA_COLORS[k % EXTRA_COLORS.length]})` }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
      <div ref={el} class="chart" role="img" aria-label={ariaLabel} />
      {tableView && (
      <details class="table-view">
        <summary>Table view</summary>
        <table class="data">
          <thead>
            <tr>
              <th />
              <th class="num">{seriesName}</th>
              {extraSeries.map((s) => (
                <th key={s.name} class="num">
                  {s.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {labels.map((l, i) => (
              <tr key={l}>
                <td>{l}</td>
                <td class="num">{format(values[i])}</td>
                {extraSeries.map((s) => (
                  <td key={s.name} class="num">
                    {s.values[i] == null ? "—" : format(s.values[i]!)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      )}
    </div>
  );
}
