import React from 'react';
import { AlertTriangle, ArrowRight } from 'lucide-react';
import { Pill } from '@components/common';
import type { BelayAlert as BelayAlertModel } from '@appTypes/models';

interface BelayAlertProps {
  alert: BelayAlertModel;
  onIntro: (alert: BelayAlertModel) => void;
}

export const BelayAlert: React.FC<BelayAlertProps> = ({ alert, onIntro }) => {
  const { dev, blocker, anchor } = alert;
  const first = (n: string) => n.split(' ')[0];
  return (
    <div
      className="panel-pink rounded-2xl p-5 md:p-6 mb-4"
      style={{ background: 'var(--color-error-bg)', borderColor: 'var(--color-error-border)' }}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5 text-error font-semibold">
          <AlertTriangle size={18} /> Belay · {dev.name} {blocker ? 'flagged a blocker' : 'is diverging'}
        </div>
        {dev.signals?.divergenceFlag && <Pill tone="danger">divergence flag</Pill>}
      </div>
      <p className="n-p3 text-text-secondary mt-2.5 mb-4 leading-relaxed">
        {blocker ? blocker.text : 'Tokens climbing while closure stays flat.'}
        {anchor ? ` ${anchor.helper.name} — ${anchor.reason}` : ''}
      </p>
      {anchor ? (
        <button className="n-btn n-btn-accent n-btn-text gap-2" onClick={() => onIntro(alert)}>
          Introduce {first(dev.name)} to {first(anchor.helper.name)} <ArrowRight size={15} />
        </button>
      ) : (
        <button className="n-btn n-btn-secondary n-btn-text gap-2" onClick={() => onIntro(alert)}>
          Reach out privately <ArrowRight size={15} />
        </button>
      )}
    </div>
  );
};

export default BelayAlert;
