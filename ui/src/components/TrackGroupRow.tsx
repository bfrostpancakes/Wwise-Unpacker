import React from 'react';
import { ChevronDown, ChevronRight, Layers } from 'lucide-react';

interface TrackGroupRowProps {
  rowHeight: number;
  groupKey: string;
  title: string;
  subtitle: string;
  count: number;
  collapsed: boolean;
  allSelected: boolean;
  someSelected: boolean;
  onToggleCollapse: (groupKey: string) => void;
  onToggleSelectGroup: (checked: boolean) => void;
}

export const TrackGroupRow: React.FC<TrackGroupRowProps> = React.memo(
  ({
    rowHeight,
    groupKey,
    title,
    subtitle,
    count,
    collapsed,
    allSelected,
    someSelected,
    onToggleCollapse,
    onToggleSelectGroup,
  }) => (
    <div
      className="track-group-row"
      style={{ height: rowHeight }}
      onClick={() => onToggleCollapse(groupKey)}
    >
      <div className="col-check" onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          checked={allSelected}
          ref={(el) => {
            if (el) el.indeterminate = !allSelected && someSelected;
          }}
          onChange={(e) => onToggleSelectGroup(e.target.checked)}
          title="Select all tracks in this group"
        />
      </div>
      <div className="group-chevron">
        {collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
      </div>
      <Layers size={14} className="text-accent" />
      <span className="group-title truncate">{title}</span>
      {subtitle && <span className="group-subtitle truncate">{subtitle}</span>}
      <span className="group-count badge badge-type">
        {count.toLocaleString()} {count === 1 ? 'track' : 'tracks'}
      </span>
    </div>
  )
);
