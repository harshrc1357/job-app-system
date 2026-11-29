"use client";

import { useState, useEffect } from "react";
import { AppSidebar } from "@/components/AppSidebar";
import { TopCalendarPanel } from "@/components/TopCalendarPanel";
import { JobsTable } from "@/components/JobsTable";
import { JobSearch } from "@/components/JobSearch";
import { ChatPanel } from "@/components/ChatPanel";
import { AnalyticsDashboard } from "@/components/AnalyticsDashboard";
import { Job } from "@/lib/types";
import { API } from "@/lib/api";

import { Target } from "@phosphor-icons/react";

export default function Home() {
  const [view, setView] = useState<"tracker" | "search" | "analytics">("tracker");
  // Get local date in YYYY-MM-DD format (toISOString() uses UTC which can roll over to tomorrow)
  const [selectedDate, setSelectedDate] = useState<string>(
    new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  );
  const [selectedModel, setSelectedModel] = useState<string>("");
  const [searchQuery, setSearchQuery] = useState("");
  const [todayJobsCount, setTodayJobsCount] = useState(0);
  const [appliedJobsCount, setAppliedJobsCount] = useState(0);
  // Only incremented by user-initiated actions (e.g. ChatPanel adds a job).
  // Background polling is handled internally by each component.
  const [forceReload, setForceReload] = useState(0);

  useEffect(() => {
    const sse = new EventSource(`${API}/events/stream`);
    sse.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        if (["job_added", "job_updated", "job_deleted"].includes(data.type)) {
          setForceReload(prev => prev + 1);
        }
      } catch (err) {
        console.error("SSE parse error", err);
      }
    };
    return () => sse.close();
  }, []);

  const handleJobsLoaded = (jobs: Job[]) => {
    setTodayJobsCount(jobs.length);
    const applied = jobs.filter(j => j.app_status === "Applied").length;
    setAppliedJobsCount(applied);
  };

  return (
    <div className="flex flex-col h-screen overflow-hidden bg-background bg-[radial-gradient(ellipse_at_top_left,_var(--tw-gradient-stops))] from-orange-500/5 via-background to-background">
      
      {/* Top Brand Header */}
      <header className="h-14 flex items-center px-6 border-b border-border bg-card/80 backdrop-blur-xl flex-shrink-0 z-50">
        <div className="flex items-center gap-3 font-medium tracking-tight text-foreground">
          <div className="w-7 h-7 rounded-md bg-primary text-primary-foreground flex items-center justify-center shadow-[0_0_15px_rgba(194,65,12,0.3)]">
            <Target weight="fill" size={18} />
          </div>
          <span className="text-sm font-semibold">Job Application System</span>
        </div>
      </header>

      <div className="flex flex-row flex-1 overflow-hidden relative min-h-0">
        <AppSidebar 
          view={view} 
          onViewChange={setView} 
        />

        <div className="flex-1 flex flex-row overflow-hidden relative min-h-0">
          {/* Main content area */}
          <div className="flex-1 flex flex-col overflow-hidden min-h-0">
            {view === "tracker" ? (
              <div className="flex-1 flex flex-col overflow-hidden min-h-0">
              <TopCalendarPanel 
                selectedDate={selectedDate} 
                onSelectDate={(date) => { setSelectedDate(date); setSearchQuery(""); }} 
                todayJobsCount={todayJobsCount}
                appliedJobsCount={appliedJobsCount}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                forceReload={forceReload}
              />
              <JobsTable 
                selectedDate={selectedDate} 
                searchQuery={searchQuery}
                selectedModel={selectedModel}
                onModelChange={setSelectedModel}
                onJobsLoaded={handleJobsLoaded}
                forceReload={forceReload}
              />
            </div>
          ) : view === "search" ? (
            <JobSearch />
          ) : (
            <AnalyticsDashboard />
          )}
        </div>
        </div>
      </div>

      <ChatPanel 
        selectedDate={selectedDate} 
        selectedModel={selectedModel} 
        onJobChange={() => setForceReload(prev => prev + 1)} 
      />
    </div>
  );
}
