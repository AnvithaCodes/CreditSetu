import { Background, Controls, Position, ReactFlow } from "@xyflow/react";
import type { Edge, Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useThemePalette } from "./themePalette";

type Props = {
  graph: {
    nodes: { id: string; label: string; type: string }[];
    edges: { source: string; target: string; relation: string; evidence: string }[];
  };
  onSelect: (id: string) => void;
};
export default function EvidenceGraph({ graph, onSelect }: Props) {
  const pal = useThemePalette();
  const clauses = graph.nodes.filter(node => node.type === "clause");
  const topics = graph.nodes.filter(node => node.type === "topic");
  const nodes: Node[] = [
    ...clauses.map((node, index) => ({
      id: node.id, position: { x: (index % 2) * 225, y: Math.floor(index / 2) * 105 },
      sourcePosition: Position.Right, targetPosition: Position.Left,
      data: { label: <button type="button" onClick={() => onSelect(node.id)}>{node.label}</button> },
      style: { width: 175, fontSize: 11, background: pal.approveBg, borderColor: pal.approve, color: pal.ink },
    })),
    ...topics.map((node, index) => ({
      id: node.id, position: { x: 500, y: index * 68 }, targetPosition: Position.Left,
      data: { label: node.label },
      style: { width: 130, fontSize: 11, background: pal.accentSoft, borderColor: pal.accent, color: pal.ink },
    })),
  ];
  const edges: Edge[] = graph.edges.map((edge, index) => {
    const crossReference = edge.relation !== "topic match";
    return {
      id: String(index), source: edge.source, target: edge.target, label: crossReference ? edge.relation : undefined,
      labelStyle: { fontSize: 9 }, style: { stroke: crossReference ? pal.accent : pal.cyan, strokeDasharray: crossReference ? undefined : "4 4" },
    };
  });
  return <div className="plat-flow" style={{ height: 320 }} aria-label="Clause and topic relationship diagram">
    <ReactFlow nodes={nodes} edges={edges} fitView nodesDraggable={false} nodesConnectable={false}
      elementsSelectable={false} preventScrolling={false}>
      <Background/><Controls showInteractive={false}/>
    </ReactFlow>
  </div>;
}

