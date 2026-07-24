import React, { useMemo } from 'react';
import {
  Chart as ChartJS,
  LinearScale,
  CategoryScale,
  PointElement,
  LineElement,
  Filler,
  type ChartOptions,
} from 'chart.js';
import { Line } from 'react-chartjs-2';
import { dayLabel, withAlpha } from './chartUtils';

ChartJS.register(LinearScale, CategoryScale, PointElement, LineElement, Filler);

interface ScoreSparklineProps {
  values: number[];
  color: string;
  height?: number;
  /** ISO dates matching `values`, one per point — shown as a small range caption below the chart. */
  dates?: string[];
}

/** Tiny axis-free trend line — the hero panel's trend strip, reused for each stat card's mini sparkline. */
export const ScoreSparkline: React.FC<ScoreSparklineProps> = ({ values, color, height = 48, dates }) => {
  const data = useMemo(
    () => ({
      labels: values.map((_, i) => i),
      datasets: [
        {
          data: values,
          borderColor: color,
          backgroundColor: withAlpha(color, 0.15),
          fill: true,
          tension: 0.4,
          borderWidth: 2,
          pointRadius: 0,
        },
      ],
    }),
    [values, color],
  );

  const options: ChartOptions<'line'> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    scales: {
      x: { display: false },
      y: { display: false },
    },
    plugins: { legend: { display: false }, tooltip: { enabled: false } },
  };

  const firstDate = dates?.[0];
  const lastDate = dates?.[dates.length - 1];

  return (
    <div>
      <div style={{ height }}>
        <Line data={data} options={options} />
      </div>
      {firstDate && lastDate && (
        <p className="mt-1 text-center text-[10px] leading-none text-text-dim">
          {dayLabel(firstDate)} – {dayLabel(lastDate)}
        </p>
      )}
    </div>
  );
};

export default ScoreSparkline;
