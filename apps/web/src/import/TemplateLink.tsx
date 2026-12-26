import { t } from '../i18n';
import { Icon } from '../ui/Icon';

/** The empty family spreadsheet, a file of the site (made by scripts/gen-template.ts). */
export const TEMPLATE_URL = '/family-tree-template.xlsx';

export function TemplateLink() {
  return (
    <a className="button button-secondary align-start" href={TEMPLATE_URL} download>
      <Icon name="download" />
      {t('template.download')}
    </a>
  );
}
