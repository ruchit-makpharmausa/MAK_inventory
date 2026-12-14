import { Children, isValidElement, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export function getSearchableOptions(children, query) {
  const term = query.trim().toLocaleLowerCase();
  return Children.toArray(children)
    .filter((child) => isValidElement(child) && child.type === 'option')
    .map((option) => {
      const text = Children.toArray(option.props.children).join('');
      return { value: String(option.props.value ?? text), text, disabled: option.props.disabled };
    })
    .filter((option) => option.text.toLocaleLowerCase().includes(term));
}

export default function SearchableSelect({ children, ...props }) {
  const select = useRef(null);
  const dialog = useRef(null);
  const list = useRef(null);
  const titleId = useId();
  const [query, setQuery] = useState(null);
  const open = query !== null && !props.disabled;
  useEffect(() => {
    if (!open) return;
    const panel = dialog.current;
    panel.showModal();
    panel.querySelector('input').focus();
    return () => panel.close();
  }, [open]);

  const close = () => {
    dialog.current?.close();
    select.current?.focus({ preventScroll: true });
    setQuery(null);
  };

  const choose = (value) => {
    const field = select.current;
    const option = Array.from(field.options).find((o) => o.value === value);
    if (field.matches(':disabled') || !option || option.disabled) return;
    if (field.value !== value) {
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    close();
  };
  const options = open ? getSearchableOptions(children, query) : [];
  const title = open && (props['aria-label'] || select.current?.labels?.[0]?.firstChild?.textContent.trim() || 'Select an option');

  return <><select {...props} ref={select} aria-haspopup="dialog" onMouseDown={(event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.focus();
    setQuery('');
  }} onClick={() => setQuery('')} onKeyDown={(event) => {
    if (event.ctrlKey || event.metaKey || event.key === 'Tab') return;
    if (['Enter', ' ', 'ArrowDown', 'ArrowUp', 'F4'].includes(event.key) || (event.key.length === 1 && !event.altKey)) {
      event.preventDefault();
      setQuery(event.key.length === 1 && event.key !== ' ' ? event.key : '');
    }
  }}>{children}</select>
    {open && createPortal(<dialog ref={dialog} className="option-picker" aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); close(); }}
      onClick={(event) => { event.stopPropagation(); if (event.target === dialog.current) close(); }}>
      <div className="option-picker-body">
        <div className="modal-heading"><strong id={titleId}>{title}</strong>
          <button type="button" className="text-button" onClick={close}>Cancel</button></div>
        <input type="search" aria-label={`Search ${title}`} placeholder="Type to filter options" value={query} onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(event) => {
            const first = list.current.querySelector('button:enabled');
            if (event.key === 'ArrowDown') { event.preventDefault(); first?.focus(); }
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); first?.click(); }
          }} />
        <div ref={list} className="option-picker-list" onKeyDown={(event) => {
          if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
          event.preventDefault();
          const buttons = Array.from(list.current.querySelectorAll('button:enabled'));
          buttons[buttons.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1)]?.focus();
        }}>
          {options.map((o) => <button type="button" key={o.value} aria-pressed={o.value === select.current.value}
            disabled={o.disabled} onClick={() => choose(o.value)}>{o.text}</button>)}
          {!options.length && <p role="status">No matching options.</p>}
        </div>
      </div>
    </dialog>, document.body)}
  </>;
}
