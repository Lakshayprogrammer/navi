import fs from 'node:fs';
import path from 'node:path';

export interface NaviSkill {
  id: string;
  trigger: string;
  steps: string[];
  description?: string;
}

const STARTER_SKILLS: NaviSkill[] = [
  {
    id: 'starter-work-mode',
    trigger: 'work mode',
    steps: ['open github', 'open gmail', 'open calendar'],
    description: 'Open daily work tabs',
  },
  {
    id: 'starter-focus-mode',
    trigger: 'focus mode',
    steps: ['timer 25m', 'note Focus session started'],
    description: 'Start a 25-minute Pomodoro timer',
  },
  {
    id: 'starter-music-mode',
    trigger: 'music mode',
    steps: ['play lofi beats to study to'],
    description: 'Auto-play focus music on YouTube',
  },
  {
    id: 'starter-morning-briefing',
    trigger: 'morning briefing',
    steps: ['what time is it', 'what date is it', 'open gmail', 'open calendar'],
    description: 'Time, date, inbox, and calendar',
  },
  {
    id: 'starter-meeting-prep',
    trigger: 'meeting prep',
    steps: ['open calendar', 'open docs', 'note Meeting prep started'],
    description: 'Open calendar, docs, and take notes',
  },
  {
    id: 'starter-research-mode',
    trigger: 'research mode',
    steps: ['open google', 'open chatgpt', 'open notepad'],
    description: 'Open research tools side by side',
  },
  {
    id: 'starter-video-mode',
    trigger: 'video mode',
    steps: ['open browser', 'resume'],
    description: 'Focus browser and play/resume video',
  },
  {
    id: 'starter-system-check',
    trigger: 'system check',
    steps: ['system info', 'open apps settings'],
    description: 'Check RAM/CPU and view installed apps',
  },
];

export function normalizeTrigger(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^(?:hey\s+navi|ok\s+navi|hi\s+navi|navi)[,:\s]+/i, '')
    .replace(/[.!?]+$/, '')
    .replace(/\s+/g, ' ');
}

export class SkillStore {
  private skills: NaviSkill[] = [];

  constructor(private readonly filePath: string) {
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) {
        this.skills = STARTER_SKILLS.map((s) => ({ ...s, steps: [...s.steps] }));
        this.save();
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (Array.isArray(parsed)) {
        this.skills = parsed
          .filter(
            (s): s is NaviSkill =>
              Boolean(s) &&
              typeof s.id === 'string' &&
              typeof s.trigger === 'string' &&
              Array.isArray(s.steps) &&
              s.steps.every((st: unknown) => typeof st === 'string'),
          )
          .map((s) => ({
            id: s.id,
            trigger: normalizeTrigger(s.trigger),
            steps: s.steps.map((st) => st.trim()).filter(Boolean).slice(0, 12),
            description: typeof s.description === 'string' ? s.description.trim().slice(0, 120) : undefined,
          }))
          .filter((s) => s.trigger && s.steps.length > 0);
        if (this.skills.length === 0) {
          this.skills = STARTER_SKILLS.map((s) => ({ ...s, steps: [...s.steps] }));
          this.save();
        }
      }
    } catch {
      this.skills = STARTER_SKILLS.map((s) => ({ ...s, steps: [...s.steps] }));
    }
  }

  private save(): void {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.skills, null, 2), 'utf8');
  }

  list(): NaviSkill[] {
    return this.skills.map((s) => ({ ...s, steps: [...s.steps] }));
  }

  triggers(): string[] {
    return this.skills.map((s) => s.trigger);
  }

  upsert(triggerRaw: string, stepsRaw: string[], description?: string): NaviSkill {
    const trigger = normalizeTrigger(triggerRaw);
    if (!trigger || trigger.length > 80) {
      throw new Error('Trigger phrase must be 1–80 characters.');
    }
    const steps = stepsRaw
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 12);
    if (steps.length === 0) {
      throw new Error('Add at least one task step.');
    }
    const existing = this.skills.find((s) => s.trigger === trigger);
    if (existing) {
      existing.steps = steps;
      existing.description = description?.trim().slice(0, 120) || undefined;
      this.save();
      return { ...existing, steps: [...existing.steps] };
    }
    const created: NaviSkill = {
      id: `skill-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      trigger,
      steps,
      description: description?.trim().slice(0, 120) || undefined,
    };
    this.skills.push(created);
    this.save();
    return { ...created, steps: [...created.steps] };
  }

  removeById(id: string): boolean {
    const before = this.skills.length;
    this.skills = this.skills.filter((s) => s.id !== id);
    if (this.skills.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  removeByTrigger(triggerRaw: string): boolean {
    const trigger = normalizeTrigger(triggerRaw);
    const before = this.skills.length;
    this.skills = this.skills.filter((s) => s.trigger !== trigger);
    if (this.skills.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  match(inputRaw: string): NaviSkill | null {
    const norm = normalizeTrigger(inputRaw);
    return this.skills.find((s) => s.trigger === norm) ?? null;
  }
}
