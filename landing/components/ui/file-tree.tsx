'use client'

import * as React from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { IconChevronRight, IconFile, IconFolder, IconFolderOpen } from '@tabler/icons-react'
import { cn } from '@/lib/utils'

export interface FileTreeNode {
  id: string
  name: string
  type: 'file' | 'folder'
  children?: FileTreeNode[]
}

export interface FileTreeProps {
  nodes: FileTreeNode[]
  selectedId?: string
  defaultSelectedId?: string
  onSelect?: (node: FileTreeNode) => void
  defaultExpandedIds?: string[]
  className?: string
}

function TreeRow({
  node,
  depth,
  selectedId,
  expandedIds,
  onToggle,
  onSelect,
  reduceMotion,
}: {
  node: FileTreeNode
  depth: number
  selectedId?: string
  expandedIds: Set<string>
  onToggle: (id: string) => void
  onSelect: (node: FileTreeNode) => void
  reduceMotion: boolean | null
}) {
  const isFolder = node.type === 'folder'
  const isExpanded = expandedIds.has(node.id)
  const isSelected = selectedId === node.id

  return (
    <div>
      <button
        type="button"
        onClick={() => {
          if (isFolder) onToggle(node.id)
          onSelect(node)
        }}
        style={{ paddingInlineStart: `${depth * 16 + 10}px` }}
        className={cn(
          'relative flex w-full cursor-pointer items-center gap-2 rounded-lg py-1.5 pe-3 text-start font-mono text-xs transition-colors',
          isSelected
            ? 'bg-foreground/10 font-medium text-foreground'
            : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
        )}
      >
        {isFolder ? (
          <motion.span
            animate={{ rotate: isExpanded ? 90 : 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.16 }}
            className="inline-flex shrink-0 text-muted-foreground"
          >
            <IconChevronRight className="size-3.5" />
          </motion.span>
        ) : (
          <span className="w-3.5 shrink-0" />
        )}

        {isFolder ? (
          isExpanded ? (
            <IconFolderOpen className="size-3.5 shrink-0 text-foreground" />
          ) : (
            <IconFolder className="size-3.5 shrink-0 text-muted-foreground" />
          )
        ) : (
          <IconFile className="size-3.5 shrink-0 text-muted-foreground" />
        )}

        <span className="truncate">{node.name}</span>
      </button>

      <AnimatePresence initial={false}>
        {isFolder && isExpanded && node.children && node.children.length > 0 && (
          <motion.div
            initial={reduceMotion ? { opacity: 1 } : { height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={reduceMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="relative overflow-hidden"
          >
            <span
              aria-hidden="true"
              style={{ insetInlineStart: `${depth * 16 + 17}px` }}
              className="pointer-events-none absolute bottom-1 top-1 w-px bg-border"
            />
            {node.children.map((child) => (
              <TreeRow
                key={child.id}
                node={child}
                depth={depth + 1}
                selectedId={selectedId}
                expandedIds={expandedIds}
                onToggle={onToggle}
                onSelect={onSelect}
                reduceMotion={reduceMotion}
              />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export const FileTree = React.forwardRef<HTMLDivElement, FileTreeProps>(
  (
    {
      nodes,
      selectedId,
      defaultSelectedId,
      onSelect,
      defaultExpandedIds = [],
      className,
    },
    ref
  ) => {
    const [uncontrolledSelected, setUncontrolledSelected] = React.useState<string | undefined>(
      defaultSelectedId
    )
    const [expandedIds, setExpandedIds] = React.useState<Set<string>>(
      () => new Set(defaultExpandedIds)
    )
    const reduceMotion = useReducedMotion()

    const activeId = selectedId ?? uncontrolledSelected

    const handleToggle = (id: string) => {
      setExpandedIds((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }

    const handleSelect = (node: FileTreeNode) => {
      if (selectedId === undefined) setUncontrolledSelected(node.id)
      onSelect?.(node)
    }

    return (
      <div
        ref={ref}
        role="tree"
        className={cn(
          'w-full max-w-xs rounded-2xl border border-border bg-surface p-2',
          className
        )}
      >
        {nodes.map((node) => (
          <TreeRow
            key={node.id}
            node={node}
            depth={0}
            selectedId={activeId}
            expandedIds={expandedIds}
            onToggle={handleToggle}
            onSelect={handleSelect}
            reduceMotion={reduceMotion}
          />
        ))}
      </div>
    )
  }
)

FileTree.displayName = 'FileTree'

