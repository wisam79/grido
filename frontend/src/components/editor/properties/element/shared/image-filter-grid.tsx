import { IMAGE_FILTERS, filterShortName } from '@/lib/templates';
import { cn } from '@/lib/utils';

interface ImageFilterGridProps {
  imageSrc?: string;
  activeFilter?: string;
  onSelect: (filterId: string) => void;
}

export function ImageFilterGrid({ imageSrc, activeFilter, onSelect }: ImageFilterGridProps) {
  const selectedId = activeFilter || 'none';

  return (
    <div className="grid grid-cols-3 gap-1.5">
      {IMAGE_FILTERS.map(({ id, name, css }) => (
        <button
          key={id}
          type="button"
          onClick={() => onSelect(id)}
          aria-pressed={selectedId === id}
          aria-label={name}
          title={name}
          className={cn(
            'flex flex-col items-center gap-1 p-1 rounded-md border transition-colors duration-150 cursor-pointer',
            'focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
            selectedId === id
              ? 'border-primary bg-primary/10 text-primary font-semibold'
              : 'border-border/60 bg-card/60 hover:bg-accent/60 text-muted-foreground hover:text-foreground',
          )}
        >
          <span className="w-full aspect-4/3 rounded-sm overflow-hidden shrink-0 border border-foreground/10 bg-muted relative">
            <img
              src={imageSrc}
              alt=""
              className="w-full h-full object-cover"
              style={{ filter: css }}
            />
          </span>
          <span className="text-mini w-full text-center leading-tight truncate px-0.5">
            {filterShortName(name)}
          </span>
        </button>
      ))}
    </div>
  );
}
