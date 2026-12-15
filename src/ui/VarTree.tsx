import { useState } from "react";
import type { VarNode } from "../ipc/api";
import { Icon } from "./Icon";

export function VarTree({ nodes, depth = 0 }: { nodes: VarNode[]; depth?: number }) {
  return (
    <div className="var-tree">
      {nodes.map((n, i) => (
        <VarRow key={n.name + i} node={n} depth={depth} />
      ))}
    </div>
  );
}

function VarRow({ node, depth }: { node: VarNode; depth: number }) {
  const [open, setOpen] = useState(false);
  const has = !!node.children?.length;
  return (
    <>
      <div className="var-row" style={{ paddingLeft: 6 + depth * 14 }} onClick={() => has && setOpen(!open)}>
        <span className="twisty">{has ? <Icon name={open ? "chevronDown" : "chevronRight"} size={12} /> : null}</span>
        <span className="var-name">{node.name}</span>
        <span className="var-eq"> = </span>
        <span className={"var-value t-" + (node.type ?? "")}>{String(node.value)}</span>
        {node.type && !["scalar", "undef", "array", "hash"].includes(node.type) && <span className="var-type">{node.type}</span>}
      </div>
      {open && has && <VarTree nodes={node.children!} depth={depth + 1} />}
    </>
  );
}
