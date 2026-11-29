"use client";

import { useState, useEffect } from "react";
import { apiFetch } from "@/lib/api";
import { Browser, Plus, Trash } from "@phosphor-icons/react";
import { formatDistanceToNow } from "date-fns";

const JOB_SITES = [
  {
    id: 'startups-gallery',
    name: 'Startups Gallery',
    // No personal session token here — it's a secret and would be public in
    // the repo's history forever. Bookmark your own signed-in link locally
    // if you want the personalized version.
    url: 'https://startups.gallery/jobs',
    description: 'Curated startup jobs from top companies',
  },
  {
    id: 'hiring-cafe',
    name: 'Hiring Cafe',
    url: 'https://hiring.cafe/',
    description: 'AI-powered job search engine',
  },
  {
    id: 'work-at-startup',
    name: 'Work at a Startup',
    url: 'https://www.workatastartup.com/jobs',
    description: 'Y Combinator startup jobs',
  },
  {
    id: 'miserably-unemployed',
    name: 'Miserably Unemployed',
    url: 'https://miserablyunemployed.com/app/board',
    description: 'Aggregated jobs across every ATS',
  },
  {
    id: 'a16z-portfolio',
    name: 'a16z Portfolio Jobs',
    url: 'https://portfoliojobs.a16z.com/jobs',
    description: '769 companies, 15K+ jobs from Andreessen Horowitz',
  },
  {
    id: 'jobright',
    name: 'Jobright',
    url: 'https://jobright.ai/jobs/recommend',
    description: 'AI-driven job matching and recommendations',
  },
  {
    id: 'wellfound',
    name: 'Wellfound',
    url: 'https://wellfound.com/jobs',
    description: 'Startup jobs and startup culture',
  },
  {
    id: 'glassdoor',
    name: 'Glassdoor',
    url: 'https://www.glassdoor.com/Job/index.htm',
    description: 'Company reviews, salaries, and jobs',
  },
  {
    id: 'linkedin',
    name: 'LinkedIn',
    url: 'https://www.linkedin.com/jobs/',
    description: 'Professional networking and job search',
  },
  {
    id: 'indeed',
    name: 'Indeed',
    url: 'https://www.indeed.com/',
    description: 'Global job search engine',
  },
];

interface Capture {
  company: string;
  role: string;
  location?: string;
  platform?: string;
  created_at: string;
}

export function JobSearch() {
  const [captures, setCaptures] = useState<Capture[]>([]);

  const loadRecentCaptures = () => {
    apiFetch("/capture/recent")
      .then((data) => setCaptures(data))
      .catch((err) => console.error(err));
  };

  useEffect(() => {
    loadRecentCaptures();
    const interval = setInterval(loadRecentCaptures, 30000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="flex-1 bg-transparent p-8 overflow-y-auto">
      <div className="max-w-6xl mx-auto space-y-12">
        <div className="flex items-center justify-between border-b border-border pb-6">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-foreground mb-2">Job Search</h1>
            <p className="text-sm text-muted-foreground">Find roles and capture descriptions with the extension.</p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-4 gap-4">
          {JOB_SITES.map((site) => {
            const domain = new URL(site.url).hostname;
            return (
              <button key={site.id} onClick={() => window.open(site.url, '_blank')} className="group relative block p-5 rounded-xl border border-border bg-card hover:bg-muted transition-all text-left flex flex-col">
                <div className="flex items-center gap-2 mb-2">
                  <img src={`https://www.google.com/s2/favicons?domain=${domain}&sz=64`} alt={`${site.name} icon`} className="w-5 h-5 rounded-sm bg-background border border-border object-contain flex-shrink-0" />
                  <div className="font-medium text-sm text-foreground group-hover:text-primary">{site.name}</div>
                </div>
                <div className="text-xs text-muted-foreground mb-4 line-clamp-2">{site.description}</div>
                <div className="text-[10px] uppercase tracking-wider text-muted-foreground opacity-60 mt-auto">Open in new tab ↗</div>
              </button>
            );
          })}
        </div>

        <div>
          <h2 className="text-sm font-semibold text-foreground mb-4 flex items-center gap-2">
            Recent Captures
            <span className="bg-primary text-primary-foreground text-[10px] px-2 py-0.5 rounded-full">{captures.length}</span>
          </h2>
          <div className="border border-border rounded-lg bg-card divide-y divide-border">
            {captures.length === 0 ? (
              <div className="p-8 text-center text-sm text-muted-foreground">
                No recent captures. Use the browser extension to extract job descriptions.
              </div>
            ) : (
              captures.map((c, i) => (
                <div key={i} className="p-4 flex items-center justify-between hover:bg-muted transition-colors">
                  <div>
                    <div className="text-sm text-foreground font-medium mb-1">
                      {c.company || "Unknown"} <span className="opacity-50 mx-1">•</span> {c.role || "Untitled Role"}
                    </div>
                    {c.location && <div className="text-xs text-muted-foreground">📍 {c.location}</div>}
                  </div>
                  <div className="text-right flex flex-col gap-1 items-end">
                    <span className="text-[10px] font-medium px-2 py-0.5 rounded bg-muted text-muted-foreground uppercase tracking-wider">{c.platform || "Web"}</span>
                    <div className="text-[10px] text-muted-foreground">
                      {formatDistanceToNow(new Date(c.created_at), { addSuffix: true })}
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
