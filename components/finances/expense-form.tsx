"use client"

import { useState } from "react"
import { createRecurringExpense, updateRecurringExpense } from "@/lib/actions/finances"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog"
import { useToast } from "@/components/ui/toast"
import type { ExpenseFrequency, RecurringExpense } from "@/lib/types"

interface ExpenseFormProps {
  expense?: RecurringExpense
  frequency: ExpenseFrequency // con la que abre un gasto nuevo
  today: string
}

export function ExpenseDialog({ open, onOpenChange, ...props }: ExpenseFormProps & { open: boolean; onOpenChange: (open: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{props.expense ? "Editar gasto" : "Registrar gasto"}</DialogTitle>
        </DialogHeader>
        {/* Adentro del contenido: se monta de nuevo en cada apertura, con datos limpios. */}
        <ExpenseFields {...props} onDone={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

function ExpenseFields({ expense, frequency: initialFrequency, today, onDone }: ExpenseFormProps & { onDone: () => void }) {
  const toast = useToast()
  const [frequency, setFrequency] = useState<string>(expense?.frequency ?? initialFrequency)
  const [category, setCategory] = useState<string>(expense?.category ?? "Other")
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setLoading(true)
    const formData = new FormData(e.currentTarget)
    formData.set("frequency", frequency)
    formData.set("category", category)

    try {
      if (expense) {
        await updateRecurringExpense(expense.id, formData)
      } else {
        await createRecurringExpense(formData)
      }
      toast(expense ? "Gasto actualizado" : "Gasto registrado")
      onDone()
    } catch {
      toast("No se pudo guardar el gasto. Intenta de nuevo.", "error")
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="name">Nombre *</Label>
        <Input id="name" name="name" defaultValue={expense?.name} placeholder="Ej. Dominio, suscripción, comisión" required />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div className="space-y-2">
          <Label htmlFor="amount">Monto en USD *</Label>
          <Input id="amount" name="amount" type="number" min="0" step="0.01" defaultValue={expense?.amount} required />
        </div>
        <div className="space-y-2">
          <Label>Frecuencia</Label>
          <Select value={frequency} onValueChange={setFrequency}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="Monthly">Mensual</SelectItem>
              <SelectItem value="Weekly">Semanal</SelectItem>
              <SelectItem value="Semestral">Semestral</SelectItem>
              <SelectItem value="Annual">Anual</SelectItem>
              <SelectItem value="One-time">Único</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
      <div className="space-y-2">
        <Label>Categoría</Label>
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="Payroll">Nómina</SelectItem>
            <SelectItem value="Software">Software y herramientas</SelectItem>
            <SelectItem value="Rent">Renta</SelectItem>
            <SelectItem value="Services">Servicios</SelectItem>
            <SelectItem value="Other">Otro</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {frequency === "One-time" ? (
        <div className="space-y-2">
          <Label htmlFor="expense_date">Fecha del gasto *</Label>
          <Input
            id="expense_date"
            name="expense_date"
            type="date"
            required
            defaultValue={expense?.expense_date ?? (expense ? "" : today)}
          />
        </div>
      ) : (
        <div className="space-y-2">
          <Label htmlFor="next_payment_date">Próximo pago</Label>
          <Input
            id="next_payment_date"
            name="next_payment_date"
            type="date"
            defaultValue={expense?.next_payment_date ?? ""}
          />
        </div>
      )}
      {expense && (
        <div className="flex items-center gap-2">
          <input
            id="is_active"
            name="is_active"
            type="checkbox"
            defaultChecked={expense?.is_active ?? true}
            className="h-4 w-4"
          />
          <Label htmlFor="is_active" className="font-normal">Activo</Label>
        </div>
      )}
      <DialogFooter className="gap-2 sm:gap-0">
        <Button type="button" variant="outline" onClick={() => onDone()}>Cancelar</Button>
        <Button type="submit" disabled={loading}>
          {loading ? "Guardando..." : expense ? "Guardar" : "Registrar"}
        </Button>
      </DialogFooter>
    </form>
  )
}
