"use client";

import { useEffect, useState, useCallback } from "react";
import { format, addMonths, subMonths, startOfMonth, endOfMonth, eachDayOfInterval, isSameMonth, isSameDay, parseISO } from "date-fns";
import { CaretLeft, CaretRight, MagnifyingGlass, CalendarBlank } from "@phosphor-icons/react";
import { apiFetch } from "@/lib/api";

interface TopCalendarProps {
  selectedDate: string; // YYYY-MM-DD
  onSelectDate: (date: string) => void;
  todayJobsCount: number;
  appliedJobsCount: number;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  forceReload: number;
}

export function TopCalendarPanel({ 
  selectedDate, onSelectDate, todayJobsCount, appliedJobsCount, 
  searchQuery, onSearchChange, forceReload
}: TopCalendarProps) {
  const [currentMonth, setCurrentMonth] = useState(new Date());
  const [calDates, setCalDates] = useState<Set<string>>(new Set());

  const fetchCalendarDates = useCallback(() => {
    apiFetch("/jobs/calendar/dates")
      .then((dates: string[]) => setCalDates(new Set(dates)))
      .catch(() => {});
  }, []);

  // Initial fetch and forceReload sync
  useEffect(() => { fetchCalendarDates(); }, [fetchCalendarDates, forceReload]);

  // Listen for job additions from the browser extension via BroadcastChannel
  useEffect(() => {
    const ch = new BroadcastChannel("job-tracker");
    ch.onmessage = (e) => {
      if (["job_added", "job_updated", "job_deleted"].includes(e.data.type)) fetchCalendarDates();
    };
    return () => ch.close();
  }, [fetchCalendarDates]);

  const today = new Date();
  const selected = parseISO(selectedDate);
  const monthStart = startOfMonth(currentMonth);
  const monthEnd = endOfMonth(currentMonth);
  
  // Pad the start to Sunday
  const startDate = new Date(monthStart);
  startDate.setDate(startDate.getDate() - startDate.getDay());
  
  // Pad the end to Saturday
  const endDate = new Date(monthEnd);
  endDate.setDate(endDate.getDate() + (6 - endDate.getDay()));

  const days = eachDayOfInterval({ start: startDate, end: endDate });

  return (
    <div className="flex-shrink-0 flex justify-center py-6 bg-transparent z-10 relative">
      <div className="bg-card border border-border shadow-[0_8px_30px_rgb(0,0,0,0.04)] rounded-2xl p-6 flex items-start gap-8 w-max max-w-full">
        
        {/* Left Column: Dashboard Overview */}
        <div className="flex flex-col gap-5 w-[280px]">
          <div>
            <h2 className="text-sm font-bold tracking-tight text-foreground mb-4">Dashboard Overview</h2>
            <div className="relative">
              <MagnifyingGlass className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" size={16} />
              <input 
                type="text" 
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search all jobs..." 
                className="w-full bg-background border border-border hover:border-orange-500/30 focus:border-orange-500/50 focus:shadow-[0_0_15px_rgba(194,65,12,0.1)] text-foreground placeholder:text-muted-foreground rounded-lg pl-9 pr-4 py-2 text-sm outline-none transition-all"
              />
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between bg-background border border-border rounded-lg px-4 py-2.5">
              <span className="text-xs font-semibold text-muted-foreground">Today&apos;s Jobs</span>
              <span className="text-sm font-bold text-foreground">[{todayJobsCount}]</span>
            </div>
            <div className="flex items-center justify-between bg-primary/10 border border-primary/20 rounded-lg px-4 py-2.5">
              <span className="text-xs font-semibold text-primary">Applied Status</span>
              <span className="text-sm font-bold text-primary">[{appliedJobsCount}]</span>
            </div>
          </div>
        </div>

        {/* Right Column: Calendar Grid */}
        <div className="w-[300px]">
          <div className="flex items-center justify-between mb-4">
            <span className="text-sm font-bold tracking-tight text-foreground pl-1">
              {format(currentMonth, "MMMM yyyy")}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setCurrentMonth(subMonths(currentMonth, 1))}
                className="w-7 h-7 flex items-center justify-center rounded border border-transparent text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <CaretLeft size={14} />
              </button>
              <button
                onClick={() => setCurrentMonth(addMonths(currentMonth, 1))}
                className="w-7 h-7 flex items-center justify-center rounded border border-transparent text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <CaretRight size={14} />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1">
            {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
              <div key={d} className="text-center text-[10px] font-medium text-muted-foreground pb-2">
                {d}
              </div>
            ))}
            {days.map((day, i) => {
              const dateStr = format(day, "yyyy-MM-dd");
              const isSelected = isSameDay(day, selected);
              const isToday = isSameDay(day, today);
              const hasJobs = calDates.has(dateStr);
              const inMonth = isSameMonth(day, currentMonth);

              return (
                <button
                  key={i}
                  onClick={() => onSelectDate(dateStr)}
                  className={`
                    relative h-8 flex items-center justify-center text-xs rounded-md transition-all border border-transparent
                    ${!inMonth ? "text-muted-foreground/30" : "text-muted-foreground hover:bg-muted hover:text-foreground"}
                    ${isToday && !isSelected ? "text-foreground font-bold border-border bg-background" : ""}
                    ${isSelected ? "bg-primary text-primary-foreground font-bold shadow-[0_2px_8px_rgba(194,65,12,0.3)]" : ""}
                  `}
                >
                  {format(day, "d")}
                  {hasJobs && (
                    <span className={`absolute bottom-1 w-1 h-1 rounded-full ${isSelected ? 'bg-primary-foreground' : 'bg-primary'}`} />
                  )}
                </button>
              );
            })}
          </div>
        </div>

      </div>
    </div>
  );
}
