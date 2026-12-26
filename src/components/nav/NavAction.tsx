import type { HTMLAttributes } from 'react';

type Props = Omit<HTMLAttributes<HTMLElement>, 'onClick'> & {
  href?: string;
  onClick: () => void;
};

export function NavAction({ href, onClick, ...props }: Props) {
  if (!href) return <button type="button" {...props} onClick={onClick} />;
  return (
    <a {...props} href={href} onClick={(event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey
        || event.shiftKey || event.altKey) return;
      event.preventDefault();
      onClick();
    }} />
  );
}
