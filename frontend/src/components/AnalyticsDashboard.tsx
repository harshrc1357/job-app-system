"use client";

import { useEffect, useState, useMemo } from "react";
import { format, subDays, eachDayOfInterval, isSameDay, parseISO, isAfter, getDay } from "date-fns";
import { 
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, LabelList,
  PieChart, Pie, Cell,
  LineChart, Line, CartesianGrid 
} from "recharts";
import { apiFetch } from "@/lib/api";

interface AnalyticsData {
  totals: {
    tracked: number;
    applied: number;
    interviews: number;
  };
  platforms: { name: string; value: number }[];
  ai_tasks: { name: string; value: number }[];
  daily_activity: { date: string; tracked: number; applied: number }[];
}

export function AnalyticsDashboard() {
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [timeframe, setTimeframe] = useState<number>(30); // 7, 30, 60, 90, 0 (all)

  useEffect(() => {
    apiFetch(`/analytics/summary?days=${timeframe}`)
      .then(setData)
      .catch(console.error);
  }, [timeframe]);

  const filteredLineData = useMemo(() => {
    if (!data?.daily_activity) return [];
    if (timeframe === 0) return data.daily_activity;
    
    const cutoff = subDays(new Date(), timeframe);
    // filter and format for line chart
    return data.daily_activity.filter(d => isAfter(parseISO(d.date), cutoff));
  }, [data, timeframe]);

  // Ensure we show something even if there are gaps (recharts line chart handles missing dates if we don't pad, but padding is better. We'll just pass the data)

  if (!data) {
    return (
      <div className="flex-1 bg-transparent p-8 flex items-center justify-center">
        <div className="text-muted-foreground animate-pulse">Loading analytics...</div>
      </div>
    );
  }

  const COLORS = ['#c2410c', '#f97316', '#fb923c', '#fdba74'];

  const renderCustomizedLabel = ({ cx, cy, midAngle, innerRadius, outerRadius, percent, value }: { cx: number; cy: number; midAngle: number; innerRadius: number; outerRadius: number; percent: number; value: number }) => {
    const RADIAN = Math.PI / 180;
    const radius = innerRadius + (outerRadius - innerRadius) * 0.5;
    const x = cx + radius * Math.cos(-midAngle * RADIAN);
    const y = cy + radius * Math.sin(-midAngle * RADIAN);
  
    return (
      <text x={x} y={y} fill="white" textAnchor="middle" dominantBaseline="central" className="text-[10px] font-semibold drop-shadow-md">
        {`${value} (${(percent * 100).toFixed(0)}%)`}
      </text>
    );
  };

  return (
    <div className="flex-1 bg-transparent p-8 overflow-y-auto">
      <div className="max-w-6xl mx-auto space-y-8">
        
        <div className="border-b border-border pb-6 flex justify-between items-end">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground mb-2">Analytics</h1>
            <p className="text-sm text-muted-foreground">Track your hustle, conversion rates, and AI leverage.</p>
          </div>
          <select 
            value={timeframe} 
            onChange={(e) => setTimeframe(Number(e.target.value))}
            className="bg-muted border border-border text-xs rounded-md px-3 py-1.5 outline-none text-foreground font-medium shadow-sm"
          >
            <option value={7}>Last 7 Days</option>
            <option value={30}>Last 30 Days</option>
            <option value={60}>Last 60 Days</option>
            <option value={90}>Last 90 Days</option>
            <option value={0}>All Time</option>
          </select>
        </div>

        {/* Tracking Activity Line Chart */}
        <div className="bg-card border border-border p-6 rounded-xl shadow-sm">
          <div className="flex items-center justify-between mb-6">
            <h2 className="text-sm font-semibold text-foreground">Total Jobs Tracked Over Time</h2>
          </div>
          <div className="h-[250px] w-full">
            <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
              <LineChart data={filteredLineData} margin={{ top: 5, right: 20, left: 0, bottom: 5 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                <XAxis 
                  dataKey="date" 
                  axisLine={false} 
                  tickLine={false} 
                  tick={{ fill: '#64748b', fontSize: 11 }} 
                  tickFormatter={(val) => format(parseISO(val), "MMM d")}
                  minTickGap={20}
                />
                <YAxis 
                  allowDecimals={false} 
                  axisLine={false} 
                  tickLine={false} 
                  tick={{ fill: '#64748b', fontSize: 11 }} 
                />
                <Tooltip 
                  contentStyle={{ backgroundColor: '#ffffff', borderColor: '#e2e8f0', borderRadius: '8px', fontSize: '12px' }}
                  labelFormatter={(val) => format(parseISO(val as string), "MMMM d, yyyy")}
                />
                <Line 
                  type="monotone" 
                  dataKey="tracked" 
                  name="Jobs Tracked"
                  stroke="#c2410c" 
                  strokeWidth={3}
                  dot={{ r: 4, fill: '#ffffff', stroke: '#c2410c', strokeWidth: 2 }}
                  activeDot={{ r: 6, fill: '#c2410c', stroke: '#ffffff' }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Totals Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-card border border-border p-5 rounded-xl shadow-sm">
            <div className="text-sm text-muted-foreground mb-1">Total Tracked</div>
            <div className="text-3xl font-bold text-foreground">{data.totals.tracked}</div>
          </div>
          <div className="bg-card border border-border p-5 rounded-xl shadow-sm">
            <div className="text-sm text-muted-foreground mb-1">Applications Submitted</div>
            <div className="text-3xl font-bold text-primary">{data.totals.applied}</div>
          </div>
          <div className="bg-card border border-border p-5 rounded-xl shadow-sm">
            <div className="text-sm text-muted-foreground mb-1">Interview Rate</div>
            <div className="text-3xl font-bold text-emerald-600">
              {data.totals.applied > 0 ? Math.round((data.totals.interviews / data.totals.applied) * 100) : 0}%
            </div>
          </div>
        </div>

        {/* Hustle Calendar Heatmap */}
        <div className="bg-card border border-border px-6 pt-3 pb-2 rounded-xl shadow-sm">
          <h2 className="text-sm font-semibold text-foreground mb-2">Application Calendar (Last Year)</h2>
          <CalendarHeatmap dailyData={data.daily_activity} />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          {/* Top Platforms */}
          <div className="bg-card border border-border p-6 rounded-xl shadow-sm">
            <h2 className="text-sm font-semibold text-foreground mb-4">Top Sources</h2>
            <div className="h-[250px] w-full">
              <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
                <BarChart data={data.platforms} layout="vertical" margin={{ top: 5, right: 40, left: 40, bottom: 5 }}>
                  <XAxis type="number" hide />
                  <YAxis dataKey="name" type="category" axisLine={false} tickLine={false} tick={{ fill: '#64748b', fontSize: 12 }} width={120} />
                  <Tooltip 
                    cursor={{ fill: 'rgba(0,0,0,0.05)' }} 
                    contentStyle={{ backgroundColor: '#ffffff', borderColor: '#e2e8f0', borderRadius: '8px', fontSize: '12px' }}
                  />
                  <Bar dataKey="value" fill="#c2410c" radius={[0, 4, 4, 0]} barSize={24}>
                    <LabelList dataKey="value" position="right" style={{ fill: '#64748b', fontSize: 12, fontWeight: 500 }} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <p className="text-[10px] text-muted-foreground text-center mt-2">
              Note: Sources are based on the tracked platform.
            </p>
          </div>

          {/* AI Productivity */}
          <div className="bg-card border border-border p-6 rounded-xl shadow-sm">
            <h2 className="text-sm font-semibold text-foreground mb-4">AI Leverage (Tasks Completed)</h2>
            <div className="h-[250px] w-full flex items-center justify-center">
              <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
                <PieChart>
                  <Pie
                    data={data.ai_tasks}
                    cx="50%"
                    cy="50%"
                    innerRadius={60}
                    outerRadius={90}
                    paddingAngle={2}
                    dataKey="value"
                    labelLine={false}
                    label={renderCustomizedLabel}
                  >
                    {data.ai_tasks.map((entry, index) => (
                      <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip contentStyle={{ backgroundColor: '#ffffff', borderColor: '#e2e8f0', borderRadius: '8px', fontSize: '12px' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="flex justify-center gap-4 mt-2 flex-wrap">
              {data.ai_tasks.map((entry, index) => (
                <div key={entry.name} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span className="w-3 h-3 rounded-full" style={{ backgroundColor: COLORS[index % COLORS.length] }} />
                  {entry.name}
                </div>
              ))}
            </div>
          </div>
        </div>

      </div>
    </div>
  );
}

// Custom Calendar Heatmap Component (Github Style)
function CalendarHeatmap({ dailyData }: { dailyData: { date: string; tracked: number; applied: number }[] }) {
  const today = new Date();
  const startDate = subDays(today, 335);
  const days = eachDayOfInterval({ start: startDate, end: today });

  // Pad the start so the first day aligns with its proper day of the week (Sunday = 0)
  const firstDay = getDay(startDate);
  const paddedDays = Array(firstDay).fill(null).concat(days);

  // Group into weeks
  const weeks: (Date | null)[][] = [];
  for (let i = 0; i < paddedDays.length; i += 7) {
    weeks.push(paddedDays.slice(i, i + 7));
  }

  const getColor = (count: number) => {
    if (count === 0) return 'bg-muted';
    if (count === 1) return 'bg-orange-200';
    if (count <= 3) return 'bg-orange-400';
    if (count <= 5) return 'bg-orange-600';
    return 'bg-orange-800';
  };

  // X Axis Month Labels
  const monthLabels: { index: number; label: string }[] = [];
  let currentMonth = -1;
  weeks.forEach((week, index) => {
    const firstValidDay = week.find(d => d !== null);
    if (firstValidDay) {
      const month = firstValidDay.getMonth();
      if (month !== currentMonth) {
        monthLabels.push({ index, label: format(firstValidDay, "MMM") });
        currentMonth = month;
      }
    }
  });

  return (
    <div className="flex flex-col gap-1 w-full">
      <div className="flex w-full">
        {/* Y Axis */}
        <div className="flex flex-col justify-between pr-2 pt-[18px] pb-[4px] text-[10px] text-muted-foreground w-8 text-right flex-shrink-0">
          <div className="flex-1" />
          <div className="leading-none flex items-center justify-end flex-1">Mon</div>
          <div className="flex-1" />
          <div className="leading-none flex items-center justify-end flex-1">Wed</div>
          <div className="flex-1" />
          <div className="leading-none flex items-center justify-end flex-1">Fri</div>
          <div className="flex-1" />
        </div>

        {/* Heatmap Area */}
        <div className="flex flex-col flex-1 w-full">
            {/* X Axis (Months) */}
            <div className="relative h-[18px] text-[10px] text-muted-foreground w-full">
              {monthLabels.map((m, i) => (
                <div 
                  key={i} 
                  className="absolute top-0 -translate-x-1/2" 
                  style={{ left: `${(m.index / weeks.length) * 100}%` }}
                >
                  {m.label}
                </div>
              ))}
            </div>

            {/* Grid */}
            <div className="flex w-full justify-between">
              {weeks.map((week, wIdx) => (
                <div key={wIdx} className="flex flex-col gap-[2px]">
                  {week.map((day, dIdx) => {
                    if (!day) return <div key={dIdx} className="w-[20px] h-[20px] rounded-[2px] bg-transparent" />;
                    
                    const dateStr = format(day, "yyyy-MM-dd");
                    const record = dailyData.find(d => d.date === dateStr);
                    const count = record ? record.applied : 0;
                    const tracked = record ? record.tracked : 0;
                    
                    let color = 'bg-muted border border-border/50';
                    if (count > 0) color = getColor(count) + ' border border-transparent';
                    else if (tracked > 0) color = 'bg-orange-100 border border-transparent';

                    return (
                      <div 
                        key={dIdx} 
                        className={`w-[20px] h-[20px] rounded-[2px] flex-shrink-0 ${color}`}
                        title={`${dateStr}: ${count} applied, ${tracked} tracked`}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
        </div>
      </div>
      
      {/* Legend */}
      <div className="flex items-center justify-end gap-1.5 sm:gap-2 text-[10px] text-muted-foreground mt-1 w-full">
        <span>Less</span>
        <div className="w-3 h-3 rounded-[2px] sm:rounded-[3px] bg-muted border border-border/50" />
        <div className="w-3 h-3 rounded-[2px] sm:rounded-[3px] bg-orange-100" />
        <div className="w-3 h-3 rounded-[2px] sm:rounded-[3px] bg-orange-200" />
        <div className="w-3 h-3 rounded-[2px] sm:rounded-[3px] bg-orange-400" />
        <div className="w-3 h-3 rounded-[2px] sm:rounded-[3px] bg-orange-600" />
        <div className="w-3 h-3 rounded-[2px] sm:rounded-[3px] bg-orange-800" />
        <span>More</span>
      </div>
    </div>
  );
}
