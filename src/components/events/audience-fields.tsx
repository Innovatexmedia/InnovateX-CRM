'use client';

import { useEffect, useState } from 'react';
import { Ban, CircleCheck, Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { toggleAudienceTag, type AudienceTags } from '@/lib/events/audience';
import type { EventFormData } from './reminder-editor';

/** The include/exclude tag pickers, shared by the create wizard and the edit dialog. */
export function AudienceFields({
  data,
  value,
  onChange,
  includeError,
}: {
  data: EventFormData;
  value: AudienceTags;
  onChange: (v: AudienceTags) => void;
  includeError?: string;
}) {
  const t = useTranslations('EventCampaign.audience');
  const { include: tagIds, exclude: excludeTagIds } = value;
  const [count, setCount] = useState<number | null>(null);

  // Approximate "who matches right now" so the user can sanity-check the tags.
  useEffect(() => {
    let cancelled = false;
    if (tagIds.length === 0) return;
    (async () => {
      const supabase = createClient();
      const load = async (ids: string[]) => {
        const out = new Set<string>();
        if (ids.length === 0) return out;
        for (let from = 0; from < 20_000; from += 1000) {
          const { data: rows } = await supabase
            .from('contact_tags')
            .select('contact_id')
            .in('tag_id', ids)
            .order('contact_id', { ascending: true })
            .range(from, from + 999);
          for (const r of rows ?? []) out.add(r.contact_id as string);
          if (!rows || rows.length < 1000) break;
        }
        return out;
      };
      const [inc, exc] = await Promise.all([load(tagIds), load(excludeTagIds)]);
      if (cancelled) return;
      setCount([...inc].filter((id) => !exc.has(id)).length);
    })();
    return () => {
      cancelled = true;
    };
  }, [tagIds, excludeTagIds]);

  if (data.loading)
    return <Loader2 className="text-primary h-5 w-5 animate-spin" />;
  if (data.tags.length === 0)
    return <p className="text-muted-foreground text-sm">{t('noTags')}</p>;

  return (
    <div className="space-y-3">
      <TagPicker
        tone="include"
        label={t('include')}
        error={includeError}
        tags={data.tags}
        selected={tagIds}
        onToggle={(id) => onChange(toggleAudienceTag(value, 'include', id))}
      />
      <TagPicker
        tone="exclude"
        label={t('exclude')}
        tags={data.tags}
        selected={excludeTagIds}
        onToggle={(id) => onChange(toggleAudienceTag(value, 'exclude', id))}
      />
      {tagIds.length > 0 && count !== null && (
        <p className="text-foreground text-sm font-medium">
          {t('matching', { count })}
        </p>
      )}
    </div>
  );
}

const TONES = {
  include: {
    Icon: CircleCheck,
    box: 'border-emerald-500/40 bg-emerald-500/5',
    title: 'text-emerald-500',
    on: 'border-emerald-500 bg-emerald-500/20 text-foreground',
    off: 'hover:border-emerald-500/60',
  },
  exclude: {
    Icon: Ban,
    box: 'border-red-500/40 bg-red-500/5',
    title: 'text-red-500',
    on: 'border-red-500 bg-red-500/20 text-foreground',
    off: 'hover:border-red-500/60',
  },
};

/** One tag list. Colour and icon tell "send to" apart from "skip" at a glance. */
function TagPicker({
  tone,
  label,
  tags,
  selected,
  onToggle,
  error,
}: {
  tone: keyof typeof TONES;
  label: string;
  tags: EventFormData['tags'];
  selected: string[];
  onToggle: (id: string) => void;
  error?: string;
}) {
  const { Icon, ...style } = TONES[tone];
  return (
    <div
      role="group"
      aria-label={label}
      className={`space-y-3 rounded-lg border p-3 ${style.box}`}
    >
      <p
        className={`flex items-center gap-2 text-sm font-semibold ${style.title}`}
      >
        <Icon className="h-4 w-4 shrink-0" />
        {label}
      </p>
      <div className="flex flex-wrap gap-2">
        {tags.map((tag) => {
          const on = selected.includes(tag.id);
          return (
            <button
              key={tag.id}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(tag.id)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors ${
                on
                  ? style.on
                  : `border-border text-muted-foreground ${style.off}`
              }`}
            >
              {on && <Icon className={`h-3.5 w-3.5 ${style.title}`} />}
              {tag.name}
            </button>
          );
        })}
      </div>
      {error && <p className="text-xs text-amber-400">{error}</p>}
    </div>
  );
}
