export interface Job {
  id: number;
  company: string;
  role: string;
  location: string;
  jd_text: string;
  platform: string;
  job_url: string;
  website_url: string;
  app_status: string;
  notes: string;
  model: string;
  _tasks?: TailorTask[];
  _filesData?: FilesData;
}

export interface TailorTask {
  id: string;
  task_type: 'resume' | 'cover_letter' | 'email';
  status: 'pending' | 'running' | 'done' | 'error';
  stage: string;
  stage_pct: number;
  error_msg?: string;
  output_path?: string;
  started_at: string;
}

export interface FileDef {
  name: string;
  type: string;
  url: string;
  previewable: boolean;
}

export interface FilesData {
  output_dir: string | null;
  files: FileDef[];
}
