export default function SidebarCollapseButton({ direction, label, onClick }) {
  return (
    <button className="sidebar-collapse-btn" onClick={onClick} title={label} aria-label={label}>
      <span className={`sidebar-collapse-btn__arrow points-${direction}`} aria-hidden="true"/>
    </button>
  );
}
