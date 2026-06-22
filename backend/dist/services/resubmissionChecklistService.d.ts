import type { RejectionCategory, RejectionSeverity } from './rejectionTaxonomyService';
export interface ChecklistItem {
    id: string;
    text: string;
    status: 'pending' | 'done';
}
export declare function buildResubmissionChecklist(category: RejectionCategory, severity: RejectionSeverity, comments: string): ChecklistItem[];
