"use client";

import { useState, useEffect, useRef, useCallback, useMemo, createContext, useContext } from "react";
import { format, parseISO } from "date-fns";
import { Plus, Trash, FileText, ClipboardText, Download, Eye, FilePdf } from "@phosphor-icons/react";
import { apiFetch, API, BACKEND_ORIGIN } from "@/lib/api";
import { Job, TailorTask, FilesData } from "@/lib/types";
import { createPortal } from "react-dom";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

// ── Shared task-progress event bus ───────────────────────────────────────────
type TaskEventData = { stage?: string; pct?: number; output_path?: string; error?: string };
type TaskListener = (data: TaskEventData) => void;
interface TailorEventsCtx { subscribe: (id: string, cb: TaskListener) => void; unsubscribe: (id: string) => void; }
const TailorEventsContext = createContext<TailorEventsCtx>({ subscribe: () => {}, unsubscribe: () => {} });

interface JobsTableProps {
  selectedDate: string;
  searchQuery: string;
  selectedModel: string;
  onModelChange: (model: string) => void;
  onJobsLoaded: (jobs: Job[]) => void;
  // Only for user-initiated reloads (e.g. ChatPanel adds a job).
  // Background polling is handled internally with smart change detection.
  forceReload: number;
}

export function JobsTable({ selectedDate, searchQuery, selectedModel, onModelChange, onJobsLoaded, forceReload }: JobsTableProps) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [previewFile, setPreviewFile] = useState<{ name: string; url: string } | null>(null);
  const [models, setModels] = useState<{id: string, label: string}[]>([]);
  // Track current job IDs so the poller can detect changes without touching state
  const jobIdsRef = useRef<string>("");

  useEffect(() => {
    apiFetch("/models")
      .then((data) => {
        setModels(data);
        if (data.length > 0 && !selectedModel) {
          onModelChange(data[0].id);
        }
      })
      .catch((err) => console.error(err));
  }, [onModelChange, selectedModel]);

  const loadJobs = useCallback(async (isSilent = false) => {
    if (!isSilent) setIsLoading(true);
    try {
      let data: Job[] = [];
      if (searchQuery.trim().length >= 2) {
        data = await apiFetch(`/jobs/search?q=${encodeURIComponent(searchQuery)}`);
      } else {
        data = await apiFetch(`/jobs/${selectedDate}`);
      }

      // Fetch tasks and files in parallel for each job
      await Promise.all(
        data.map(async (job) => {
          try {
            job._tasks = await apiFetch(`/tailor/job/${job.id}/tasks`);
          } catch {
            job._tasks = [];
          }
          try {
            job._filesData = await apiFetch(`/jobs/${job.id}/files`);
          } catch {
            job._filesData = { output_dir: null, files: [] };
          }
        })
      );

      const newIdKey = data.map(j => j.id).sort().join(",");
      jobIdsRef.current = newIdKey;
      setJobs(data);
      onJobsLoaded(data);
    } catch (e) {
      console.error(e);
      setJobs([]);
      onJobsLoaded([]);
    } finally {
      setIsLoading(false);
    }
  }, [selectedDate, searchQuery, onJobsLoaded]);

  const prevDate = useRef(selectedDate);
  const prevSearch = useRef(searchQuery);

  // Full reload when date/query changes, silent reload for forceReload
  useEffect(() => { 
    const isSilent = (selectedDate === prevDate.current && searchQuery === prevSearch.current && forceReload > 0);
    prevDate.current = selectedDate;
    prevSearch.current = searchQuery;
    loadJobs(isSilent); 
  }, [selectedDate, searchQuery, forceReload, loadJobs]);

  // Listen for job additions from the browser extension via BroadcastChannel
  useEffect(() => {
    const ch = new BroadcastChannel("job-tracker");
    ch.onmessage = (e) => {
      if (e.data.type === "job_added") loadJobs();
    };
    return () => ch.close();
  }, [loadJobs]);

  // Single SSE connection for all task progress — replaces per-task EventSources
  const taskListenersRef = useRef<Map<string, TaskListener>>(new Map());
  useEffect(() => {
    const sse = new EventSource(`${API}/events/stream`);
    sse.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "task_progress" || msg.type === "task_error") {
          const { task_id, ...data } = msg.data as { task_id: string } & TaskEventData;
          taskListenersRef.current.get(task_id)?.(data);
        }
      } catch { /* ignore parse errors */ }
    };
    return () => sse.close();
  }, []);

  const tailorEvents = useMemo<TailorEventsCtx>(() => ({
    subscribe: (id, cb) => taskListenersRef.current.set(id, cb),
    unsubscribe: (id) => taskListenersRef.current.delete(id),
  }), []);

  async function handleAddJob() {
    try {
      const res = await apiFetch(`/jobs/${selectedDate}`, {
        method: "POST",
        body: JSON.stringify({ model: selectedModel }),
      });
      const newJob: Job = {
        id: res.id, company: "", role: "", location: "", jd_text: "", platform: "", job_url: "", website_url: "", app_status: "Not Applied", notes: "", model: selectedModel, _tasks: [], _filesData: { output_dir: null, files: [] }
      };
      setJobs((prev) => [...prev, newJob]);
      onJobsLoaded([...jobs, newJob]);
    } catch (e) {
      console.error(e);
    }
  }

  async function handleDeleteJob(id: number) {
    if (!confirm("Are you sure you want to delete this job?")) return;
    try {
      await apiFetch(`/jobs/${id}`, { method: "DELETE" });
      const newJobs = jobs.filter(j => j.id !== id);
      setJobs(newJobs);
      onJobsLoaded(newJobs);
    } catch (e) {
      console.error(e);
    }
  }

  const dateLabel = searchQuery.trim().length >= 2 
    ? `Search Results for "${searchQuery}"`
    : format(parseISO(selectedDate), "EEEE, MMMM d, yyyy");

  return (
    <TailorEventsContext.Provider value={tailorEvents}>
    <main className="flex-1 flex flex-col min-w-0 min-h-0 bg-transparent">
      <div className="flex-shrink-0 px-6 pt-0 pb-2 flex items-center justify-between">
        <h1 className="text-lg font-semibold tracking-tight">{dateLabel}</h1>
        <div className="flex items-center gap-6">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-muted-foreground">AI Model:</span>
            <Select value={selectedModel} onValueChange={(val) => val && onModelChange(val)}>
              <SelectTrigger className="w-[220px] h-8 text-xs bg-card border-border hover:border-border/80 transition-colors shadow-sm">
                <SelectValue placeholder="Loading..." />
              </SelectTrigger>
              <SelectContent className="bg-card border-border text-foreground shadow-lg">
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id} className="text-xs">
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <button
            onClick={handleAddJob}
            className="flex items-center gap-2 bg-primary text-primary-foreground px-4 py-2 text-xs font-medium rounded-md hover:bg-primary/90 transition-colors shadow-[0_0_15px_rgba(194,65,12,0.2)]"
          >
            <Plus weight="bold" />
            Add Job
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 px-6 pb-6 pt-2 flex flex-col">
        {isLoading ? (
          <div className="flex items-center justify-center h-full text-muted-foreground text-sm">Loading...</div>
        ) : jobs.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground gap-4">
            <ClipboardText size={48} weight="thin" className="opacity-30" />
            <div className="text-center">
              <h3 className="font-medium text-foreground mb-1">No jobs</h3>
              <p className="text-sm">Click Add Job to start tracking applications.</p>
            </div>
          </div>
        ) : (
          <div className="flex-1 overflow-auto border border-border rounded-lg bg-card shadow-sm">
            <table className="w-full min-w-[1200px] text-sm text-left relative">
              <thead className="sticky top-0 z-10 bg-muted text-xs uppercase tracking-wider text-muted-foreground font-medium shadow-[0_1px_0_hsl(var(--border))]">
                <tr>
                  <th className="px-4 py-3 w-[140px]">Company</th>
                  <th className="px-4 py-3 w-[160px]">Role</th>
                  <th className="px-4 py-3 w-[120px]">Location</th>
                  <th className="px-4 py-3 w-[100px]">Platform</th>
                  <th className="px-4 py-3 w-[150px]">Job URL</th>
                  <th className="px-4 py-3 w-[130px]">Status</th>
                  <th className="px-4 py-3">Notes</th>
                  <th className="px-4 py-3 w-[60px] text-center">JD</th>
                  <th className="px-4 py-3 w-[200px]">Actions</th>
                  <th className="px-4 py-3 w-[200px]">Files</th>
                  <th className="px-4 py-3 w-[40px]"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {jobs.map((job) => (
                  <JobRow key={job.id} job={job} onDelete={() => handleDeleteJob(job.id)} selectedModel={selectedModel} onPreview={setPreviewFile} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      
      {previewFile && (
        <PreviewModal file={previewFile} onClose={() => setPreviewFile(null)} />
      )}
    </main>
    </TailorEventsContext.Provider>
  );
}

// --------------------------------------------------------------------------------

const getStatusColor = (s: string) => {
  if (s === "Offer") return "text-emerald-600 font-medium";
  if (s === "Rejected") return "text-red-600 font-medium";
  if (s === "Interviewing") return "text-blue-600 font-medium";
  if (s === "Applied") return "text-blue-500";
  return "text-muted-foreground";
};

function JobRow({ job, onDelete, selectedModel, onPreview }: { job: Job, onDelete: () => void, selectedModel: string, onPreview: (f: { name: string; url: string }) => void }) {
  const [localJob, setLocalJob] = useState(job);
  const [isJdModalOpen, setJdModalOpen] = useState(false);
  const [isEditingUrl, setIsEditingUrl] = useState(false);
  const saveTimeout = useRef<NodeJS.Timeout>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLocalJob(job);
  }, [job]);

  const handleChange = (field: keyof Job, value: string) => {
    setLocalJob(prev => ({ ...prev, [field]: value }));
    
    if (saveTimeout.current) clearTimeout(saveTimeout.current);
    saveTimeout.current = setTimeout(async () => {
      try {
        await apiFetch(`/jobs/${job.id}`, {
          method: "PUT",
          body: JSON.stringify({ [field]: value }),
        });
      } catch (e) {
        console.error("Save failed", e);
      }
    }, 600);
  };

  const getLatestTask = (type: string) => {
    const tasks = (localJob._tasks || []).filter(t => t.task_type === type);
    if (!tasks.length) return null;
    return tasks.sort((a, b) => b.started_at.localeCompare(a.started_at))[0];
  };

  const handleTaskUpdate = async (t: TailorTask) => {
    setLocalJob(prev => ({
      ...prev,
      _tasks: [...(prev._tasks || []).filter(x => x.id !== t.id), t]
    }));

    if (t.status === "done") {
      try {
        const filesData = await apiFetch(`/jobs/${job.id}/files`);
        setLocalJob(prev => ({ ...prev, _filesData: filesData }));
      } catch (e) {
        console.error("Failed to refresh files", e);
      }
    }
  };
  return (
    <tr className="group hover:bg-muted/40 transition-colors">
      <td className="px-2 py-2">
        <input type="text" value={(localJob.company as string) || ""} onChange={(e) => handleChange("company", e.target.value)} placeholder="Company" className="w-full bg-transparent border border-transparent hover:border-border/50 focus:border-primary/50 focus:bg-primary/5 rounded px-2 py-1.5 outline-none transition-colors text-sm" />
      </td>
      <td className="px-2 py-2">
        <input type="text" value={(localJob.role as string) || ""} onChange={(e) => handleChange("role", e.target.value)} placeholder="Role title" className="w-full bg-transparent border border-transparent hover:border-border/50 focus:border-primary/50 focus:bg-primary/5 rounded px-2 py-1.5 outline-none transition-colors text-sm" />
      </td>
      <td className="px-2 py-2">
        <input type="text" value={(localJob.location as string) || ""} onChange={(e) => handleChange("location", e.target.value)} placeholder="Location..." className="w-full bg-transparent border border-transparent hover:border-border/50 focus:border-primary/50 focus:bg-primary/5 rounded px-2 py-1.5 outline-none transition-colors text-sm" />
      </td>
      <td className="px-2 py-2">
        <input type="text" value={(localJob.platform as string) || ""} onChange={(e) => handleChange("platform", e.target.value)} placeholder="LinkedIn..." className="w-full bg-transparent border border-transparent hover:border-border/50 focus:border-primary/50 focus:bg-primary/5 rounded px-2 py-1.5 outline-none transition-colors text-sm" />
      </td>
      <td className="px-2 py-2">
        {localJob.job_url && !isEditingUrl ? (
          <div className="flex items-center justify-between px-2 py-1.5">
            <a href={localJob.job_url} target="_blank" rel="noreferrer" className="text-primary hover:underline font-medium truncate max-w-[100px] text-xs">View Job ↗</a>
            <button onClick={() => setIsEditingUrl(true)} className="text-muted-foreground hover:text-foreground text-xs">✎</button>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            <input type="text" value={(localJob.job_url as string) || ""} onChange={(e) => handleChange("job_url", e.target.value)} placeholder="https://..." className="w-full bg-transparent border border-transparent hover:border-border/50 focus:border-primary/50 focus:bg-primary/5 rounded px-2 py-1.5 outline-none transition-colors text-sm" />
            {isEditingUrl && <button onClick={() => setIsEditingUrl(false)} className="text-muted-foreground hover:text-foreground text-xs">✓</button>}
          </div>
        )}
      </td>
      <td className="px-2 py-2">
        <select
          value={localJob.app_status}
          onChange={(e) => handleChange("app_status", e.target.value)}
          className={`w-full bg-transparent border border-transparent hover:border-border/50 focus:border-primary/50 rounded px-2 py-1.5 outline-none text-sm appearance-none cursor-pointer transition-colors ${getStatusColor(localJob.app_status)}`}
        >
          {["Not Applied", "Applied", "Interviewing", "Rejected", "Offer"].map(s => (
            <option key={s} value={s} className="bg-card text-foreground">{s}</option>
          ))}
        </select>
      </td>
      <td className="px-2 py-2">
        <input type="text" value={(localJob.notes as string) || ""} onChange={(e) => handleChange("notes", e.target.value)} placeholder="Notes..." className="w-full bg-transparent border border-transparent hover:border-border/50 focus:border-primary/50 focus:bg-primary/5 rounded px-2 py-1.5 outline-none transition-colors text-sm" />
      </td>
      <td className="px-2 py-2 text-center">
        <button 
          onClick={() => setJdModalOpen(true)}
          className="p-1.5 rounded-md hover:bg-muted transition-colors text-muted-foreground hover:text-foreground"
        >
          {localJob.jd_text ? <FileText weight="fill" className="text-primary" /> : <ClipboardText />}
        </button>
      </td>
      <td className="px-4 py-3">
        <div className="flex flex-col gap-1.5">
          <ActionButton type="resume" label="Tailor Resume" job={localJob} selectedModel={selectedModel} task={getLatestTask("resume")} onTaskUpdate={handleTaskUpdate} />
          <ActionButton type="cover_letter" label="Cover Letter" job={localJob} selectedModel={selectedModel} task={getLatestTask("cover_letter")} onTaskUpdate={handleTaskUpdate} />
          <ActionButton type="email" label="HR Email" job={localJob} selectedModel={selectedModel} task={getLatestTask("email")} onTaskUpdate={handleTaskUpdate} />
        </div>
      </td>
      <td className="px-4 py-3">
        <FilesColumn data={localJob._filesData} onPreview={onPreview} />
      </td>
      <td className="px-2 py-3 text-center">
        <button onClick={onDelete} className="p-1.5 text-muted-foreground hover:text-red-500 hover:bg-red-500/10 rounded-md transition-colors opacity-0 group-hover:opacity-100">
          <Trash />
        </button>
      </td>

      {isJdModalOpen && (
        <JdModal 
          job={localJob} 
          onClose={() => setJdModalOpen(false)} 
          onSave={(text) => { handleChange("jd_text", text); setJdModalOpen(false); }} 
        />
      )}
    </tr>
  );
}

// --------------------------------------------------------------------------------

function ActionButton({ type, label, job, selectedModel, task, onTaskUpdate }: { type: string, label: string, job: Job, selectedModel: string, task: TailorTask | null, onTaskUpdate: (t: TailorTask) => void }) {
  const isRunning = task?.status === "running";
  const isDone = task?.status === "done";
  const isError = task?.status === "error";
  const { subscribe, unsubscribe } = useContext(TailorEventsContext);

  useEffect(() => {
    if (task?.status !== "running") return;
    const id = task.id;
    subscribe(id, (data) => {
      if (data.error) {
        onTaskUpdate({ id, task_type: task.task_type, started_at: task.started_at, status: "error", stage: data.error, stage_pct: 0, error_msg: data.error });
        unsubscribe(id);
        return;
      }
      onTaskUpdate({ id, task_type: task.task_type, started_at: task.started_at, status: data.pct === 100 ? "done" : "running", stage: data.stage ?? "", stage_pct: data.pct ?? 0, output_path: data.output_path });
      if (data.pct === 100) unsubscribe(id);
    });
    return () => unsubscribe(id);
  }, [task?.id, task?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleStart = async () => {
    try {
      const endpoint = { resume: "resume", cover_letter: "cover-letter", email: "email" }[type];
      const res = await apiFetch(`/tailor/${job.id}/${endpoint}`, {
        method: "POST",
        body: JSON.stringify({ model: selectedModel }),
      });
      onTaskUpdate({ id: res.task_id, task_type: type as "resume" | "cover_letter" | "email", status: "running", stage: "Starting...", stage_pct: 0, started_at: new Date().toISOString() });
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="flex flex-col gap-1 w-full">
      <button
        disabled={isRunning}
        onClick={handleStart}
        className={`w-full text-left px-2 py-1.5 text-xs font-medium rounded border transition-colors flex items-center justify-between
          ${isRunning ? "border-foreground/30 text-foreground animate-pulse bg-muted" : ""}
          ${isDone ? "border-emerald-500/30 text-emerald-600 bg-emerald-50 hover:bg-emerald-100" : ""}
          ${isError ? "border-red-500/30 text-red-600 bg-red-50" : ""}
          ${!isRunning && !isDone && !isError ? "border-border text-muted-foreground hover:text-foreground hover:bg-muted hover:border-border/80" : ""}
        `}
      >
        <span className="truncate flex-1">
          {isRunning ? (task?.stage || `Running ${label}...`) : isDone ? `Done` : label}
        </span>
        {isRunning && task?.stage_pct !== undefined && (
          <span className="text-[10px] ml-2 text-muted-foreground whitespace-nowrap">
            {Math.round(task.stage_pct)}%
          </span>
        )}
      </button>
      {isRunning && (
        <div className="w-full bg-muted h-1 rounded-full overflow-hidden">
          <div className="bg-primary h-full transition-all duration-300" style={{ width: `${task?.stage_pct || 0}%` }} />
        </div>
      )}
    </div>
  );
}

// --------------------------------------------------------------------------------

const getFileTheme = (name: string) => {
  const ext = name.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'pdf': return {
      container: 'border border-rose-500/30 bg-rose-500/10 text-rose-400',
      buttonHover: 'hover:bg-rose-500/20 hover:text-rose-300',
      divider: 'border-l-rose-500/30'
    };
    case 'tex': return {
      container: 'border border-indigo-500/30 bg-indigo-500/10 text-indigo-400',
      buttonHover: 'hover:bg-indigo-500/20 hover:text-indigo-300',
      divider: 'border-l-indigo-500/30'
    };
    case 'md': return {
      container: 'border border-blue-500/30 bg-blue-500/10 text-blue-400',
      buttonHover: 'hover:bg-blue-500/20 hover:text-blue-300',
      divider: 'border-l-blue-500/30'
    };
    case 'docx':
    case 'doc': return {
      container: 'border border-cyan-500/30 bg-cyan-500/10 text-cyan-400',
      buttonHover: 'hover:bg-cyan-500/20 hover:text-cyan-300',
      divider: 'border-l-cyan-500/30'
    };
    default: return {
      container: 'border border-border bg-muted text-muted-foreground',
      buttonHover: 'hover:bg-accent hover:text-foreground',
      divider: 'border-l-border'
    };
  }
};

function FilesColumn({ data, onPreview }: { data?: FilesData, onPreview: (f: { name: string; url: string }) => void }) {
  if (!data || !data.output_dir || !data.files.length) {
    return <span className="text-[10px] text-muted-foreground">No files</span>;
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-[10px] text-muted-foreground truncate max-w-[180px]" title={data.output_dir}>
        📁 {data.output_dir.split(/[\\/]/).slice(-2).join('/')}
      </div>
      <div className="flex flex-wrap gap-1">
        {data.files.map(f => {
          const theme = getFileTheme(f.name);
          const absoluteUrl = BACKEND_ORIGIN + f.url;
          return (
            <div key={f.name} className={`flex overflow-hidden rounded transition-colors ${theme.container}`}>
              <button onClick={() => onPreview({ ...f, url: absoluteUrl })} className={`flex items-center gap-1 px-1.5 py-1 text-[10px] transition-colors ${theme.buttonHover}`}>
                {f.name.endsWith('.pdf') ? <FilePdf weight="fill" /> : <FileText weight="fill" />}
                <span className="font-medium">{f.name.split('_')[0]}</span>
              </button>
              <a href={absoluteUrl} download className={`px-1.5 py-1 flex items-center justify-center border-l transition-colors ${theme.divider} ${theme.buttonHover}`} title="Download">
                <Download size={10} weight="bold" />
              </a>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// --------------------------------------------------------------------------------

function JdModal({ job, onClose, onSave }: { job: Job, onClose: () => void, onSave: (text: string) => void }) {
  const [text, setText] = useState(job.jd_text || "");
  const [mounted, setMounted] = useState(false);

  useEffect(() => setMounted(true), []);

  if (!mounted) return null;

  return createPortal(
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[100] flex items-center justify-center p-4">
      <div className="bg-card border border-border w-full max-w-2xl rounded-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-border flex justify-between items-center bg-muted/50">
          <h2 className="font-semibold text-sm">Job Description — {job.company || "Unnamed"}</h2>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground"><Trash /></button>
        </div>
        <div className="p-4 flex-1">
          <textarea 
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full h-[400px] bg-background border border-border rounded-md p-3 text-sm font-sans outline-none focus:border-primary/50 text-foreground resize-none"
            placeholder="Paste the job description here..."
          />
        </div>
        <div className="px-4 py-3 border-t border-border flex justify-end gap-2 bg-muted/50">
          <button onClick={onClose} className="px-4 py-2 text-xs font-medium border border-border rounded-md hover:bg-background text-muted-foreground hover:text-foreground transition-colors">Cancel</button>
          <button onClick={() => onSave(text)} className="px-4 py-2 text-xs font-medium bg-primary text-primary-foreground rounded-md hover:bg-primary/90 transition-colors">Save JD</button>
        </div>
      </div>
    </div>,
    document.body
  );
}

// --------------------------------------------------------------------------------

function PreviewModal({ file, onClose }: { file: { name: string; url: string }, onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const isPdf = file.name.endsWith('.pdf');
  const isDocx = file.name.endsWith('.docx') || file.name.endsWith('.doc');
  const url = file.url;  // absolute URL pointing to backend static mount

  useEffect(() => {
    if (isPdf) return;

    if (isDocx) {
      fetch(url)
        .then(r => { if (!r.ok) throw new Error("Failed"); return r.arrayBuffer(); })
        .then(async buffer => {
          try {
            const mammoth = await import("mammoth");
            const result = await mammoth.convertToHtml({ arrayBuffer: buffer });
            setHtmlContent(result.value);
          } catch (err) {
            console.error("Mammoth error:", err);
            setError("Failed to parse docx document.");
          }
        })
        .catch((err: Error) => setError("Failed to load file."));
    } else {
      fetch(url)
        .then(r => { if (!r.ok) throw new Error("Failed"); return r.text(); })
        .then(setText)
        .catch((err: Error) => setError("Failed to load file."));
    }
  }, [file, isPdf, isDocx, url]);

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[200] flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-card border border-border w-full max-w-4xl h-[80vh] rounded-xl shadow-2xl flex flex-col overflow-hidden" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-border flex justify-between items-center bg-muted/50">
          <h2 className="font-semibold text-sm">Preview: {file.name}</h2>
          <div className="flex items-center gap-3">
            {!isPdf && text && (
              <button onClick={() => navigator.clipboard.writeText(text)} className="text-xs text-muted-foreground hover:text-foreground">📋 Copy</button>
            )}
            <a href={url} download className="text-xs text-muted-foreground hover:text-foreground">📥 Download</a>
            <button onClick={onClose} className="text-muted-foreground hover:text-foreground"><Trash size={16} /></button>
          </div>
        </div>
        <div className="flex-1 bg-background overflow-auto p-4">
          {isPdf ? (
            <iframe src={url} className="w-full h-full bg-white rounded-md border border-border" />
          ) : error ? (
            <div className="text-red-400 text-sm">{error}</div>
          ) : htmlContent !== null ? (
            <div 
              className="text-sm text-foreground bg-card p-4 rounded-md border border-border max-w-none 
                [&>p]:mb-4 [&>p:last-child]:mb-0 
                [&>h1]:text-2xl [&>h1]:font-bold [&>h1]:mb-4 [&>h1]:mt-6 
                [&>h2]:text-xl [&>h2]:font-bold [&>h2]:mb-3 [&>h2]:mt-5 
                [&>h3]:text-lg [&>h3]:font-bold [&>h3]:mb-2 [&>h3]:mt-4 
                [&>ul]:list-disc [&>ul]:pl-6 [&>ul]:mb-4 
                [&>ol]:list-decimal [&>ol]:pl-6 [&>ol]:mb-4
                [&>table]:w-full [&>table]:mb-4 [&>table]:border-collapse
                [&_td]:border [&_td]:border-border [&_td]:p-2
                [&_th]:border [&_th]:border-border [&_th]:p-2 [&_th]:font-bold"
              dangerouslySetInnerHTML={{ __html: htmlContent }} 
            />
          ) : text !== null ? (
            <pre className="text-xs font-mono text-muted-foreground whitespace-pre-wrap">{text}</pre>
          ) : (
            <div className="text-muted-foreground text-sm">Loading...</div>
          )}
        </div>
      </div>
    </div>
  );
}
