'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { createClient } from '@/lib/supabase/client';
import { toggleAudienceTag, type AudienceTags } from '@/lib/events/audience';
import type { EventFormData } from './reminder-editor';

/** The include/exclude tag pickers, shared by the create wizard and the edit dialog. */
export function AudienceFields({
  data,
  value,
  onChange,
}: {
  data: EventFormData;
  value: AudienceTags;
  onChange: (v: AudienceTags) => void;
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
    <div className="space-y-5">
      <TagPicker
        label={t('include')}
        tags={data.tags}
        selected={tagIds}
        onToggle={(id) => onChange(toggleAudienceTag(value, 'include', id))}
      />
      <TagPicker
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

function TagPicker({
  label,
  tags,
  selected,
  onToggle,
}: {
  label: string;
  tags: EventFormData['tags'];
  selected: string[];
  onToggle: (id: string) => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-muted-foreground text-sm">{label}</p>
      <div className="flex flex-wrap gap-2">
        {tags.map((tag) => {
          const on = selected.includes(tag.id);
          return (
            <button
              key={tag.id}
              type="button"
              onClick={() => onToggle(tag.id)}
              className={`rounded-full border px-3 py-1 text-sm transition-colors ${
                on
                  ? 'border-primary bg-primary/15 text-foreground'
                  : 'border-border text-muted-foreground hover:border-primary/50'
              }`}
            >
              {tag.name}
            </button>
          );
        })}
      </div>
    </div>
  );
}
