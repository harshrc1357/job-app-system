"use client";

import { Target, MagnifyingGlass, ChartBar } from "@phosphor-icons/react";

interface AppSidebarProps {
  view: "tracker" | "search" | "analytics";
  onViewChange: (view: "tracker" | "search" | "analytics") => void;
}

export function AppSidebar({ view, onViewChange }: AppSidebarProps) {
  const navItems = [
    { id: "tracker", label: "Tracker", icon: Target },
    { id: "search", label: "Job Search", icon: MagnifyingGlass },
    { id: "analytics", label: "Analytics", icon: ChartBar },
  ] as const;

  return (
    <aside className="w-[240px] h-screen flex-shrink-0 flex flex-col border-r border-border bg-card/80 backdrop-blur-xl z-50">
      {/* Navigation */}
      <nav className="flex-1 px-4 py-6 flex flex-col gap-1 overflow-y-auto pt-8">
        <div className="text-xs font-semibold text-muted-foreground uppercase tracking-widest mb-3 px-2">Menu</div>
        {navItems.map((item) => {
          const isActive = view === item.id;
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              onClick={() => onViewChange(item.id)}
              className={`flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-all ${
                isActive
                  ? "bg-primary text-primary-foreground shadow-[0_4px_14px_rgba(194,65,12,0.25)]"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted"
              }`}
            >
              <Icon size={18} weight={isActive ? "fill" : "regular"} />
              {item.label}
            </button>
          );
        })}
      </nav>
    </aside>
  );
}
