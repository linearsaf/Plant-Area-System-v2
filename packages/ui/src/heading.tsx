import { Breadcrumbs } from './breadcrumbs';
import type { BreadcrumbItem } from './breadcrumbs-model';

export function Heading({
  eyebrow,
  breadcrumbs,
  includeHome = true,
  title,
  description,
  children,
}: {
  eyebrow: string;
  breadcrumbs?: readonly BreadcrumbItem[];
  includeHome?: boolean;
  title: string;
  description: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="heading">
      <div>
        {breadcrumbs ? (
          <Breadcrumbs
            items={breadcrumbs}
            includeHome={includeHome}
            fallback={eyebrow ? <p className="eyebrow">{eyebrow}</p> : null}
          />
        ) : (
          <p className="eyebrow">{eyebrow}</p>
        )}
        <h1>{title}</h1>
        <p className="muted">{description}</p>
      </div>
      {children}
    </div>
  );
}
