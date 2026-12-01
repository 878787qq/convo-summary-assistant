export interface CaptureTask {
  id: string;
  title: string;
  uri: string;
  createdAt: string;
  status: 'queued' | 'syncing' | 'synced';
}

let tasks: CaptureTask[] = [];

export function enqueueTask(task: CaptureTask): CaptureTask[] {
  tasks = [task, ...tasks];
  return tasks;
}

export function listTasks(): CaptureTask[] {
  return tasks;
}

export function markTaskSynced(id: string): CaptureTask[] {
  tasks = tasks.map((task) => (task.id === id ? { ...task, status: 'synced' } : task));
  return tasks;
}

export function clearTasks(): void {
  tasks = [];
}
