import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/router';
import {
  ChevronDown,
  ChevronRight,
  CreditCard,
  ExternalLink,
  Loader2,
  Receipt,
  Trash2
} from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { PageGuard } from '@/components/ui/AccessGuard';
import { Breadcrumb } from '@/components/ui/Breadcrumb';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmationModal } from '@/components/ui/ConfirmationModal';
import { MultiSelect } from '@/components/ui/MultiSelect';
import { useToast } from '@/components/ui/ToastContext';
import { useAuth } from '@/contexts/AuthContext';
import { useConfirmation } from '@/hooks/useConfirmation';
import api from '@/lib/api';
import {
  getAvailableCreditLimit,
  getInvoiceReferenceLabel,
  getUsedCreditLimit
} from '@/utils/creditCards';
import { getCreditCardTheme } from '@/utils/creditCardAppearance';
import {
  formatCalendarDate,
  getTransactionDisplayStatus,
  getTransactionDisplayStatusClasses,
  getTransactionDisplayStatusLabel
} from '@/utils/financialStatus';
import { formatTransactionDescription } from '@/utils/transactions';

interface CreditCardAccount {
  id: number;
  name: string;
  balance?: string;
  creditLimit?: string | null;
  cardColor?: string | null;
  isActive?: boolean;
}

interface ExpenseCategory {
  id: number;
  name: string;
  type: string;
  color: string;
  icon?: string | null;
}

interface PurchaseInstallment {
  id: number;
  installmentNumber: number;
  totalInstallments: number;
  amount: string;
  dueDate: string | null;
  scheduledDate: string | null;
  status: string;
  creditCardInvoice: {
    id?: number;
    referenceYear: number;
    referenceMonth: number;
    dueDate?: string | null;
    status: string;
  } | null;
}

interface CreditCardPurchaseListItem {
  groupKey: string;
  isIndividualInstallment?: boolean;
  purchaseGroupId: string | null;
  representativeTransactionId: number;
  description: string;
  notes: string;
  purchaseDate: string;
  installmentAmount: string;
  totalAmount: string;
  installmentCount: number;
  card: {
    id: number;
    name: string;
  };
  category: {
    id: number;
    name: string;
    color: string;
    icon?: string | null;
  } | null;
  installments: PurchaseInstallment[];
}

interface CardPurchaseGroup {
  cardId: string;
  card: CreditCardAccount | null;
  purchases: CreditCardPurchaseListItem[];
  listedTotalAmount: number;
  totalPurchaseCount: number;
  currentPage: number;
  totalPages: number;
}

const PAGE_SIZE = 20;
const FETCH_PAGE_SIZE = 100;
const MIN_INSTALLMENT_COUNT = 2;

function formatCurrency(value: string | number) {
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format(Number(value || 0));
}

function areStringArraysEqual(left: string[], right: string[]) {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((value, index) => value === right[index]);
}

function areNumberRecordsEqual(
  left: Record<string, number>,
  right: Record<string, number>
) {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) {
    return false;
  }

  return leftKeys.every((key) => left[key] === right[key]);
}

function getInstallmentStatus(installment: PurchaseInstallment) {
  const displayStatus = getTransactionDisplayStatus({
    status: installment.status,
    dueDate: installment.dueDate,
    creditCardInvoice: installment.creditCardInvoice
  });

  return {
    label: getTransactionDisplayStatusLabel(displayStatus.status),
    classes: getTransactionDisplayStatusClasses(displayStatus.status)
  };
}

function getInstallmentDisplayStatus(installment: PurchaseInstallment) {
  return getTransactionDisplayStatus({
    status: installment.status,
    dueDate: installment.dueDate,
    creditCardInvoice: installment.creditCardInvoice
  }).status;
}

function getRemainingInstallmentCount(purchase: CreditCardPurchaseListItem) {
  return purchase.installments.filter((installment) => {
    const status = getInstallmentDisplayStatus(installment);
    return status !== 'PAID' && status !== 'SETTLED' && status !== 'CANCELED';
  }).length;
}

function getRemainingInstallmentsLabel(purchase: CreditCardPurchaseListItem) {
  const remainingInstallments = getRemainingInstallmentCount(purchase);

  return `${remainingInstallments} restante${remainingInstallments === 1 ? '' : 's'}`;
}

function getLastInvoiceReferenceLabel(purchase: CreditCardPurchaseListItem) {
  const lastInstallment = [...purchase.installments].sort((left, right) => {
    const leftDate =
      left.creditCardInvoice?.dueDate || left.dueDate || left.scheduledDate || '';
    const rightDate =
      right.creditCardInvoice?.dueDate || right.dueDate || right.scheduledDate || '';

    return rightDate.localeCompare(leftDate);
  })[0];

  if (!lastInstallment) {
    return '-';
  }

  const lastDueDate =
    lastInstallment.creditCardInvoice?.dueDate ||
    lastInstallment.dueDate ||
    lastInstallment.scheduledDate;

  if (lastDueDate) {
    return formatCalendarDate(lastDueDate, {
      month: '2-digit',
      year: 'numeric'
    });
  }

  if (lastInstallment.creditCardInvoice) {
    return getInvoiceReferenceLabel(
      lastInstallment.creditCardInvoice.referenceYear,
      lastInstallment.creditCardInvoice.referenceMonth
    );
  }

  return formatCalendarDate(
    lastInstallment.dueDate || lastInstallment.scheduledDate,
    {
      month: '2-digit',
      year: 'numeric'
    }
  );
}

function isInstallmentPurchase(purchase: CreditCardPurchaseListItem) {
  return purchase.isIndividualInstallment || purchase.installmentCount >= MIN_INSTALLMENT_COUNT;
}

function CreditCardPurchasesPageInner() {
  const router = useRouter();
  const confirmation = useConfirmation();
  const { isCompanyOwner } = useAuth();
  const { addToast } = useToast();
  const [cards, setCards] = useState<CreditCardAccount[]>([]);
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [purchases, setPurchases] = useState<CreditCardPurchaseListItem[]>([]);
  const [selectedCardIds, setSelectedCardIds] = useState<string[]>([]);
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<string[]>([]);
  const [expandedPurchaseKeys, setExpandedPurchaseKeys] = useState<string[]>([]);
  const [expandedCardIds, setExpandedCardIds] = useState<string[]>([]);
  const [cardsLoading, setCardsLoading] = useState(true);
  const [categoriesLoading, setCategoriesLoading] = useState(true);
  const [loading, setLoading] = useState(false);
  const [filtersInitialized, setFiltersInitialized] = useState(false);
  const [cardGroupsInitialized, setCardGroupsInitialized] = useState(false);
  const [currentPageByCard, setCurrentPageByCard] = useState<Record<string, number>>({});
  const [deletingPurchaseKey, setDeletingPurchaseKey] = useState<string | null>(null);

  const requestedCardId =
    typeof router.query.cardId === 'string' && router.query.cardId.length > 0
      ? router.query.cardId
      : null;

  const cardOptions = useMemo(
    () =>
      cards.map((card) => ({
        value: card.id.toString(),
        label: card.name
      })),
    [cards]
  );
  const categoryOptions = useMemo(
    () =>
      categories.map((category) => ({
        value: category.id.toString(),
        label: category.name
      })),
    [categories]
  );
  const cardsById = useMemo(
    () => new Map(cards.map((card) => [card.id.toString(), card])),
    [cards]
  );
  const hasCategoryOptions = categoryOptions.length > 0;
  const filtersLoading = cardsLoading || categoriesLoading;
  const shouldBlockPurchaseFetch =
    selectedCardIds.length === 0 || (hasCategoryOptions && selectedCategoryIds.length === 0);
  const shouldApplyCategoryFilter =
    hasCategoryOptions &&
    selectedCategoryIds.length > 0 &&
    selectedCategoryIds.length < categoryOptions.length;
  const purchaseGroupsByCard = useMemo<CardPurchaseGroup[]>(() => {
    const groupedPurchases = new Map<string, CreditCardPurchaseListItem[]>();

    for (const purchase of purchases) {
      const cardId = purchase.card.id.toString();
      const existing = groupedPurchases.get(cardId);

      if (existing) {
        existing.push(purchase);
        continue;
      }

      groupedPurchases.set(cardId, [purchase]);
    }

    return Array.from(groupedPurchases.entries()).map(([cardId, cardPurchases]) => {
      const totalPurchaseCount = cardPurchases.length;
      const totalPages = Math.max(Math.ceil(totalPurchaseCount / PAGE_SIZE), 1);
      const currentPage = Math.min(currentPageByCard[cardId] || 1, totalPages);
      const startIndex = (currentPage - 1) * PAGE_SIZE;
      const paginatedPurchases = cardPurchases.slice(startIndex, startIndex + PAGE_SIZE);
      const listedTotalAmount = paginatedPurchases.reduce(
        (total, purchase) => total + Number(purchase.totalAmount || 0),
        0
      );

      return {
        cardId,
        card: cardsById.get(cardId) || null,
        purchases: paginatedPurchases,
        listedTotalAmount,
        totalPurchaseCount,
        currentPage,
        totalPages
      };
    });
  }, [cardsById, currentPageByCard, purchases]);

  useEffect(() => {
    void Promise.all([fetchCards(), fetchCategories()]);
  }, []);

  useEffect(() => {
    if (!router.isReady || filtersLoading || filtersInitialized) {
      return;
    }

    const availableCardIds = cards.map((card) => card.id.toString());
    const availableCategoryIds = categories.map((category) => category.id.toString());
    const nextSelectedCardIds =
      requestedCardId && availableCardIds.includes(requestedCardId)
        ? [requestedCardId]
        : availableCardIds;

    setSelectedCategoryIds(availableCategoryIds);
    setSelectedCardIds(nextSelectedCardIds);
    setFiltersInitialized(true);
  }, [cards, categories, filtersInitialized, filtersLoading, requestedCardId, router.isReady]);

  useEffect(() => {
    if (!filtersInitialized) {
      return;
    }

    const availableIdSet = new Set(cards.map((card) => card.id.toString()));

    setSelectedCardIds((previous) => {
      const nextValues = previous.filter((value) => availableIdSet.has(value));
      return areStringArraysEqual(previous, nextValues) ? previous : nextValues;
    });
  }, [cards, filtersInitialized]);

  useEffect(() => {
    if (!filtersInitialized) {
      return;
    }

    const availableIdSet = new Set(categories.map((category) => category.id.toString()));

    setSelectedCategoryIds((previous) => {
      const nextValues = previous.filter((value) => availableIdSet.has(value));
      return areStringArraysEqual(previous, nextValues) ? previous : nextValues;
    });
  }, [categories, filtersInitialized]);

  useEffect(() => {
    if (!filtersInitialized) {
      return;
    }

    if (shouldBlockPurchaseFetch) {
      setPurchases([]);
      setCurrentPageByCard({});
      setExpandedPurchaseKeys([]);
      setExpandedCardIds([]);
      setCardGroupsInitialized(false);
      setLoading(false);
      return;
    }

    void fetchPurchases();
  }, [
    filtersInitialized,
    selectedCardIds,
    selectedCategoryIds,
    shouldApplyCategoryFilter,
    shouldBlockPurchaseFetch
  ]);

  useEffect(() => {
    const availableKeys = new Set(
      purchaseGroupsByCard.flatMap((group) => group.purchases.map((purchase) => purchase.groupKey))
    );

    setExpandedPurchaseKeys((previous) => {
      const nextValues = previous.filter((key) => availableKeys.has(key));
      return areStringArraysEqual(previous, nextValues) ? previous : nextValues;
    });
  }, [purchaseGroupsByCard]);

  useEffect(() => {
    const purchaseCountByCard = new Map<string, number>();

    for (const purchase of purchases) {
      const cardId = purchase.card.id.toString();
      purchaseCountByCard.set(cardId, (purchaseCountByCard.get(cardId) || 0) + 1);
    }

    setCurrentPageByCard((previous) => {
      const nextValues: Record<string, number> = {};

      purchaseCountByCard.forEach((count, cardId) => {
        const totalPages = Math.max(Math.ceil(count / PAGE_SIZE), 1);
        nextValues[cardId] = Math.min(previous[cardId] || 1, totalPages);
      });

      return areNumberRecordsEqual(previous, nextValues) ? previous : nextValues;
    });
  }, [purchases]);

  useEffect(() => {
    const visibleCardIds = purchaseGroupsByCard.map((group) => group.cardId);

    if (visibleCardIds.length === 0) {
      setExpandedCardIds([]);
      setCardGroupsInitialized(false);
      return;
    }

    if (!cardGroupsInitialized) {
      setExpandedCardIds(visibleCardIds);
      setCardGroupsInitialized(true);
      return;
    }

    setExpandedCardIds((previous) => {
      const previousSet = new Set(previous);
      const nextValues = visibleCardIds.filter((cardId) => previousSet.has(cardId));

      for (const cardId of visibleCardIds) {
        if (!previousSet.has(cardId)) {
          nextValues.push(cardId);
        }
      }

      return areStringArraysEqual(previous, nextValues) ? previous : nextValues;
    });
  }, [cardGroupsInitialized, purchaseGroupsByCard]);

  async function fetchCards() {
    setCardsLoading(true);

    try {
      const response = await api.get('/financial/credit-cards');
      setCards(response.data || []);
    } catch (error: any) {
      addToast(error.response?.data?.error || 'Erro ao carregar cartoes', 'error');
    } finally {
      setCardsLoading(false);
    }
  }

  async function fetchCategories() {
    setCategoriesLoading(true);

    try {
      const response = await api.get('/financial/categories', {
        params: { type: 'EXPENSE' }
      });
      setCategories(response.data || []);
    } catch (error: any) {
      addToast(error.response?.data?.error || 'Erro ao carregar categorias', 'error');
    } finally {
      setCategoriesLoading(false);
    }
  }

  async function fetchPurchases() {
    setLoading(true);

    try {
      const buildParams = (page: number) => {
        const params = new URLSearchParams({
          page: page.toString(),
          pageSize: FETCH_PAGE_SIZE.toString()
        });

        selectedCardIds.forEach((cardId) => params.append('accountIds', cardId));

        if (shouldApplyCategoryFilter) {
          selectedCategoryIds.forEach((categoryId) => params.append('categoryIds', categoryId));
        }

        return params.toString();
      };

      const fetchPurchasePage = async (page: number) => {
        const response = await api.get(`/financial/credit-card-purchases?${buildParams(page)}`);
        return response.data;
      };

      const firstPage = await fetchPurchasePage(1);
      const serverPageCount = Math.max(Number(firstPage.pages || 1), 1);
      const aggregatedPurchases: CreditCardPurchaseListItem[] = [...(firstPage.data || [])];

      if (serverPageCount > 1) {
        const remainingPages = await Promise.all(
          Array.from({ length: serverPageCount - 1 }, (_, index) =>
            fetchPurchasePage(index + 2)
          )
        );

        for (const pageData of remainingPages) {
          aggregatedPurchases.push(...(pageData.data || []));
        }
      }

      setPurchases(aggregatedPurchases.filter(isInstallmentPurchase));
    } catch (error: any) {
      addToast(error.response?.data?.error || 'Erro ao carregar compras no cartao', 'error');
    } finally {
      setLoading(false);
    }
  }

  function handleCardChange(values: string[]) {
    setCurrentPageByCard({});
    setSelectedCardIds(values);
  }

  function handleCategoryChange(values: string[]) {
    setCurrentPageByCard({});
    setSelectedCategoryIds(values);
  }

  function handleCardPageChange(cardId: string, nextPage: number) {
    setCurrentPageByCard((previous) => {
      const currentPage = previous[cardId] || 1;

      if (currentPage === nextPage) {
        return previous;
      }

      return {
        ...previous,
        [cardId]: nextPage
      };
    });
  }

  function toggleCardGroup(cardId: string) {
    setExpandedCardIds((previous) =>
      previous.includes(cardId)
        ? previous.filter((value) => value !== cardId)
        : [...previous, cardId]
    );
  }

  function togglePurchaseDetails(groupKey: string) {
    setExpandedPurchaseKeys((previous) =>
      previous.includes(groupKey)
        ? previous.filter((value) => value !== groupKey)
        : [...previous, groupKey]
    );
  }

  function handleDeletePurchase(purchase: CreditCardPurchaseListItem) {
    const scopeLabel = purchase.isIndividualInstallment
      ? 'a parcela importada'
      : purchase.purchaseGroupId ? 'a compra inteira' : 'a compra';

    confirmation.confirm(
      {
        title: 'Confirmar Exclusao',
        message: `Tem certeza que deseja excluir ${scopeLabel} "${formatTransactionDescription(
          purchase.description
        )}"? Esta acao nao pode ser desfeita.`,
        confirmText: 'Excluir',
        cancelText: 'Cancelar',
        type: 'danger'
      },
      async () => {
        setDeletingPurchaseKey(purchase.groupKey);

        try {
          await api.delete(`/financial/transactions/${purchase.representativeTransactionId}`, {
            params: purchase.purchaseGroupId ? { scope: 'purchase' } : undefined
          });
          addToast('Compra excluida com sucesso', 'success');
          await fetchPurchases();
        } catch (error: any) {
          addToast(error.response?.data?.error || 'Erro ao excluir compra no cartao', 'error');
          throw error;
        } finally {
          setDeletingPurchaseKey((current) =>
            current === purchase.groupKey ? null : current
          );
        }
      }
    );
  }

  const selectedCardsSummary = `${selectedCardIds.length} de ${cards.length} cartao${
    cards.length === 1 ? '' : 'es'
  } selecionado${selectedCardIds.length === 1 ? '' : 's'}`;
  const selectedCategoriesSummary = !hasCategoryOptions
    ? 'Sem categorias de despesa cadastradas'
    : selectedCategoryIds.length === categoryOptions.length
      ? categoryOptions.length === 1
        ? 'A unica categoria cadastrada'
        : `Todas as ${categoryOptions.length} categorias`
      : `${selectedCategoryIds.length} de ${categoryOptions.length} categoria${
          categoryOptions.length === 1 ? '' : 's'
        } selecionada${selectedCategoryIds.length === 1 ? '' : 's'}`;

  return (
    <DashboardLayout title="Compras Parceladas no Cartao">
      <Breadcrumb
        items={[
          { label: 'Dashboard', href: '/' },
          { label: 'Financeiro' },
          { label: 'Cartoes e Faturas', href: '/financial/credit-cards' },
          { label: 'Compras Parceladas no Cartao' }
        ]}
      />

      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-text">Compras Parceladas no Cartao</h1>
          <p className="mt-1 text-sm text-text-muted">
            Visualize apenas compras parceladas, com detalhe das parcelas e vencimentos por cartao.
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link href="/financial/credit-cards">
            <Button variant="outline" className="flex items-center gap-2">
              <CreditCard size={16} />
              Cartoes e Faturas
            </Button>
          </Link>
          <Link href="/financial/transactions/new-credit-card-purchase">
            <Button variant="accent" className="flex items-center gap-2">
              <Receipt size={16} />
              Nova Compra no Cartao
            </Button>
          </Link>
        </div>
      </div>

      <Card className="mb-6">
        <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end">
          <MultiSelect
            label="Cartoes"
            options={cardOptions}
            values={selectedCardIds}
            onChange={handleCardChange}
            placeholder={cardsLoading ? 'Carregando cartoes...' : 'Selecione os cartoes'}
            disabled={cardsLoading}
          />
          <MultiSelect
            label="Categorias"
            options={categoryOptions}
            values={selectedCategoryIds}
            onChange={handleCategoryChange}
            placeholder={
              categoriesLoading
                ? 'Carregando categorias...'
                : hasCategoryOptions
                  ? 'Selecione as categorias'
                  : 'Nenhuma categoria de despesa'
            }
            disabled={categoriesLoading || !hasCategoryOptions}
          />
          <div className="rounded-lg border border-border bg-elevated px-4 py-3 text-sm text-text-muted">
            <div>{selectedCardsSummary}</div>
            <div className="mt-2">{selectedCategoriesSummary}</div>
          </div>
        </div>
      </Card>

      {filtersLoading ? (
        <Card>
          <div className="flex items-center justify-center gap-3 py-12 text-text-muted">
            <Loader2 size={18} className="animate-spin" />
            Carregando filtros...
          </div>
        </Card>
      ) : cards.length === 0 ? (
        <Card>
          <div className="py-12 text-center">
            <CreditCard size={48} className="mx-auto mb-4 text-text-subtle" />
            <p className="text-text-muted">Nenhum cartao de credito disponivel.</p>
          </div>
        </Card>
      ) : selectedCardIds.length === 0 ? (
        <Card>
          <div className="py-12 text-center">
            <CreditCard size={48} className="mx-auto mb-4 text-text-subtle" />
            <p className="text-text-muted">
              Selecione ao menos um cartao para ver as compras parceladas.
            </p>
          </div>
        </Card>
      ) : hasCategoryOptions && selectedCategoryIds.length === 0 ? (
        <Card>
          <div className="py-12 text-center">
            <Receipt size={48} className="mx-auto mb-4 text-text-subtle" />
            <p className="text-text-muted">
              Selecione ao menos uma categoria para ver as compras parceladas.
            </p>
          </div>
        </Card>
      ) : loading ? (
        <Card>
          <div className="flex items-center justify-center gap-3 py-12 text-text-muted">
            <Loader2 size={18} className="animate-spin" />
            Carregando compras parceladas...
          </div>
        </Card>
      ) : purchaseGroupsByCard.length === 0 ? (
        <Card>
          <div className="py-12 text-center">
            <Receipt size={48} className="mx-auto mb-4 text-text-subtle" />
            <p className="text-text-muted">
              Nenhuma compra parcelada encontrada para os filtros selecionados.
            </p>
          </div>
        </Card>
      ) : (
        <>
          <div className="space-y-4">
            {purchaseGroupsByCard.map((group) => {
              const card = group.card;
              const isExpanded = expandedCardIds.includes(group.cardId);
              const usedLimit = card ? getUsedCreditLimit(card) : 0;
              const availableLimit = card ? getAvailableCreditLimit(card) : null;
              const cardTheme = getCreditCardTheme(card?.cardColor);

              return (
                <Card
                  key={group.cardId}
                  className={`overflow-hidden border-transparent p-0 ${card?.isActive === false ? 'opacity-70' : ''}`}
                >
                  <div className="rounded-xl border" style={cardTheme.cardStyle}>
                    <button
                      type="button"
                      onClick={() => toggleCardGroup(group.cardId)}
                      className="flex w-full flex-col gap-4 border-b px-5 py-4 text-left transition-[filter] hover:brightness-[1.03]"
                      style={{ borderColor: cardTheme.panelStyle.borderColor }}
                      aria-expanded={isExpanded}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                          <div
                            className="rounded-lg border p-2"
                            style={{
                              ...cardTheme.panelStyle,
                              color: cardTheme.secondaryTextColor
                            }}
                          >
                            {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                          </div>
                          <div>
                            <div
                              className="text-lg font-semibold"
                              style={{ color: cardTheme.primaryTextColor }}
                            >
                              {card?.name || group.purchases[0].card.name}
                            </div>
                            <div
                              className="mt-1 text-sm"
                              style={{ color: cardTheme.secondaryTextColor }}
                            >
                              {group.purchases.length} de {group.totalPurchaseCount} compra
                              {group.totalPurchaseCount === 1 ? '' : 's'} parcelada
                              {group.totalPurchaseCount === 1 ? '' : 's'}
                              {group.totalPages > 1 ? ` - Pagina ${group.currentPage} de ${group.totalPages}` : ''}
                              {' '}- Total listado: {formatCurrency(group.listedTotalAmount)}
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                        <div className="rounded-lg border px-4 py-3" style={cardTheme.panelStyle}>
                          <div
                            className="text-xs uppercase tracking-wide"
                            style={{ color: cardTheme.tertiaryTextColor }}
                          >
                            Limite
                          </div>
                          <div
                            className="mt-1 text-lg font-semibold"
                            style={{ color: cardTheme.primaryTextColor }}
                          >
                            {card?.creditLimit ? formatCurrency(card.creditLimit) : 'Nao configurado'}
                          </div>
                        </div>
                        <div className="rounded-lg border px-4 py-3" style={cardTheme.panelStyle}>
                          <div
                            className="text-xs uppercase tracking-wide"
                            style={{ color: cardTheme.tertiaryTextColor }}
                          >
                            Consumido
                          </div>
                          <div
                            className="mt-1 text-lg font-semibold"
                            style={{ color: cardTheme.primaryTextColor }}
                          >
                            {formatCurrency(usedLimit)}
                          </div>
                        </div>
                        <div className="rounded-lg border px-4 py-3" style={cardTheme.panelStyle}>
                          <div
                            className="text-xs uppercase tracking-wide"
                            style={{ color: cardTheme.tertiaryTextColor }}
                          >
                            Disponivel
                          </div>
                          <div
                            className="mt-1 text-lg font-semibold"
                            style={{
                              color:
                                availableLimit !== null && availableLimit < 0
                                  ? '#FDBA74'
                                  : cardTheme.primaryTextColor
                            }}
                          >
                            {availableLimit === null ? 'Nao configurado' : formatCurrency(availableLimit)}
                          </div>
                        </div>
                      </div>
                    </button>

                    {isExpanded && (
                      <div
                        className="overflow-x-auto rounded-b-xl"
                        style={cardTheme.panelStyle}
                      >
                        <table className="w-full min-w-[1160px]">
                          <thead
                            className="text-left text-xs uppercase tracking-wide"
                            style={{ color: cardTheme.tertiaryTextColor }}
                          >
                            <tr>
                              <th className="w-14 px-4 py-3">Detalhe</th>
                              <th className="px-4 py-3">Descricao</th>
                              <th className="px-4 py-3 text-right">Valor Total</th>
                              <th className="px-4 py-3">Compra</th>
                              <th className="px-4 py-3">Parcelas</th>
                              <th className="px-4 py-3 text-right">Valor da Parcela</th>
                              <th className="px-4 py-3">Ultima Fatura</th>
                              <th className="px-4 py-3">Faltam</th>
                              <th className="px-4 py-3">Categoria</th>
                              <th className="px-4 py-3 text-right">Acoes</th>
                            </tr>
                          </thead>
                        <tbody>
                          {group.purchases.map((purchase) => {
                            const isPurchaseExpanded = expandedPurchaseKeys.includes(purchase.groupKey);
                            const isDeletingPurchase = deletingPurchaseKey === purchase.groupKey;
                            const individual = purchase.isIndividualInstallment ? purchase.installments[0] : null;

                            return (
                              <React.Fragment key={purchase.groupKey}>
                                <tr
                                  className="align-top text-sm"
                                  style={{
                                    borderTop: `1px solid ${String(cardTheme.panelStyle.borderColor)}`,
                                    color: cardTheme.secondaryTextColor
                                  }}
                                >
                                  <td className="px-4 py-4">
                                    <button
                                      type="button"
                                      onClick={() => togglePurchaseDetails(purchase.groupKey)}
                                      className="rounded border p-2 transition-colors"
                                      style={{
                                        ...cardTheme.panelStyle,
                                        color: cardTheme.secondaryTextColor
                                      }}
                                      title={isPurchaseExpanded ? 'Ocultar parcelas' : 'Mostrar parcelas'}
                                    >
                                      {isPurchaseExpanded ? (
                                        <ChevronDown size={16} />
                                      ) : (
                                        <ChevronRight size={16} />
                                      )}
                                    </button>
                                  </td>
                                  <td className="px-4 py-4">
                                    <div
                                      className="font-medium"
                                      style={{ color: cardTheme.primaryTextColor }}
                                    >
                                      {purchase.description}
                                    </div>
                                    <div
                                      className="mt-1 text-xs"
                                      style={{ color: cardTheme.tertiaryTextColor }}
                                    >
                                      {individual
                                        ? `Parcela ${individual.installmentNumber}/${individual.totalInstallments} · Open Finance`
                                        : `${purchase.installmentCount} parcelas`}
                                    </div>
                                  </td>
                                  <td
                                    className="px-4 py-4 text-right font-semibold"
                                    style={{ color: cardTheme.primaryTextColor }}
                                  >
                                    {individual ? '—' : formatCurrency(purchase.totalAmount)}
                                  </td>
                                  <td className="px-4 py-4">
                                    {formatCalendarDate(purchase.purchaseDate)}
                                  </td>
                                  <td className="px-4 py-4">
                                    {individual?.totalInstallments ?? purchase.installmentCount}x
                                  </td>
                                  <td
                                    className="px-4 py-4 text-right font-medium"
                                    style={{ color: cardTheme.primaryTextColor }}
                                  >
                                    {formatCurrency(purchase.installmentAmount)}
                                  </td>
                                  <td className="px-4 py-4">
                                    {individual ? '—' : getLastInvoiceReferenceLabel(purchase)}
                                  </td>
                                  <td className="px-4 py-4">
                                    {individual ? '—' : getRemainingInstallmentsLabel(purchase)}
                                  </td>
                                  <td className="px-4 py-4">
                                    {purchase.category ? (
                                      <span
                                        className="inline-flex rounded-full px-2 py-1 text-xs font-medium text-text"
                                        style={{ backgroundColor: purchase.category.color }}
                                      >
                                        {purchase.category.name}
                                      </span>
                                    ) : (
                                      <span className="text-text-subtle">Sem categoria</span>
                                    )}
                                  </td>
                                  <td className="px-4 py-4 text-right">
                                    <div className="flex items-center justify-end gap-1">
                                      <Link href={`/financial/transactions/${purchase.representativeTransactionId}`}>
                                        <button
                                          type="button"
                                        className="p-1 text-text-muted transition-colors hover:text-accent"
                                        title="Abrir compra"
                                        aria-label="Abrir compra"
                                      >
                                        <ExternalLink size={14} />
                                        </button>
                                      </Link>
                                      {isCompanyOwner && (
                                        <button
                                          type="button"
                                          onClick={() => handleDeletePurchase(purchase)}
                                          disabled={isDeletingPurchase}
                                          className="p-1 text-text-muted transition-colors hover:text-tone-red disabled:cursor-not-allowed disabled:text-text-subtle"
                                          title={isDeletingPurchase ? 'Excluindo compra' : 'Excluir compra'}
                                          aria-label={isDeletingPurchase ? 'Excluindo compra' : 'Excluir compra'}
                                        >
                                          {isDeletingPurchase ? (
                                            <Loader2 size={14} className="animate-spin" />
                                          ) : (
                                            <Trash2 size={14} />
                                          )}
                                        </button>
                                      )}
                                    </div>
                                  </td>
                                </tr>

                                {isPurchaseExpanded && (
                                  <tr
                                    style={{
                                      borderTop: `1px solid ${String(cardTheme.panelStyle.borderColor)}`
                                    }}
                                  >
                                    <td colSpan={10} className="px-4 py-4">
                                      <div className="mb-4 flex flex-wrap gap-3 text-sm">
                                        <div
                                          className="rounded-lg border px-3 py-2"
                                          style={{
                                            ...cardTheme.panelStyle,
                                            color: cardTheme.secondaryTextColor
                                          }}
                                        >
                                          {individual ? 'Valor importado' : 'Total'}:{' '}
                                          <span
                                            className="font-medium"
                                            style={{ color: cardTheme.primaryTextColor }}
                                          >
                                            {formatCurrency(purchase.totalAmount)}
                                          </span>
                                        </div>
                                        <div
                                          className="rounded-lg border px-3 py-2"
                                          style={{
                                            ...cardTheme.panelStyle,
                                            color: cardTheme.secondaryTextColor
                                          }}
                                        >
                                          Compra em:{' '}
                                          <span
                                            className="font-medium"
                                            style={{ color: cardTheme.primaryTextColor }}
                                          >
                                            {formatCalendarDate(purchase.purchaseDate)}
                                          </span>
                                        </div>
                                      </div>

                                      {purchase.notes && (
                                        <div
                                          className="mb-4 rounded-lg border px-3 py-2 text-sm"
                                          style={{
                                            ...cardTheme.panelStyle,
                                            color: cardTheme.secondaryTextColor
                                          }}
                                        >
                                          {purchase.notes}
                                        </div>
                                      )}

                                      <div
                                        className="overflow-x-auto rounded-lg border"
                                        style={cardTheme.panelStyle}
                                      >
                                        <table className="w-full min-w-[720px]">
                                          <thead
                                            className="text-left text-xs uppercase tracking-wide"
                                            style={{ color: cardTheme.tertiaryTextColor }}
                                          >
                                            <tr>
                                              <th className="px-3 py-2">Parcela</th>
                                              <th className="px-3 py-2">Fatura</th>
                                              <th className="px-3 py-2">Vencimento</th>
                                              <th className="px-3 py-2">Status</th>
                                              <th className="px-3 py-2 text-right">Valor</th>
                                            </tr>
                                          </thead>
                                          <tbody>
                                            {purchase.installments.map((installment) => {
                                              const installmentStatus = getInstallmentStatus(installment);

                                              return (
                                                <tr
                                                  key={installment.id}
                                                  className="text-sm"
                                                  style={{
                                                    borderTop: `1px solid ${String(cardTheme.panelStyle.borderColor)}`,
                                                    color: cardTheme.secondaryTextColor
                                                  }}
                                                >
                                                  <td className="px-3 py-2">
                                                    {installment.installmentNumber}/{installment.totalInstallments}
                                                  </td>
                                                  <td className="px-3 py-2">
                                                    {installment.creditCardInvoice
                                                      ? getInvoiceReferenceLabel(
                                                          installment.creditCardInvoice.referenceYear,
                                                          installment.creditCardInvoice.referenceMonth
                                                        )
                                                      : '-'}
                                                  </td>
                                                  <td className="px-3 py-2">
                                                    {formatCalendarDate(
                                                      installment.creditCardInvoice?.dueDate || installment.dueDate
                                                    )}
                                                  </td>
                                                  <td className="px-3 py-2">
                                                    <span
                                                      className={`inline-flex rounded-full px-2 py-1 text-xs font-medium ${installmentStatus.classes}`}
                                                    >
                                                      {installmentStatus.label}
                                                    </span>
                                                  </td>
                                                  <td
                                                    className="px-3 py-2 text-right font-medium"
                                                    style={{ color: cardTheme.primaryTextColor }}
                                                  >
                                                    {formatCurrency(installment.amount)}
                                                  </td>
                                                </tr>
                                              );
                                            })}
                                          </tbody>
                                        </table>
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>

                      {group.totalPages > 1 && (
                        <div
                          className="flex items-center justify-between gap-4 border-t px-4 py-4"
                          style={{ borderColor: cardTheme.panelStyle.borderColor }}
                        >
                          <div
                            className="text-sm"
                            style={{ color: cardTheme.secondaryTextColor }}
                          >
                            Pagina {group.currentPage} de {group.totalPages} neste cartao
                          </div>
                          <div className="flex gap-3">
                            <Button
                              type="button"
                              variant="outline"
                              disabled={group.currentPage <= 1}
                              aria-label={`Pagina anterior de ${card?.name || group.purchases[0].card.name}`}
                              onClick={() =>
                                handleCardPageChange(group.cardId, Math.max(1, group.currentPage - 1))
                              }
                            >
                              Anterior
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={group.currentPage >= group.totalPages}
                              aria-label={`Proxima pagina de ${card?.name || group.purchases[0].card.name}`}
                              onClick={() =>
                                handleCardPageChange(
                                  group.cardId,
                                  Math.min(group.totalPages, group.currentPage + 1)
                                )
                              }
                            >
                              Proxima
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  </div>
                </Card>
              );
            })}
          </div>
        </>
      )}

      <ConfirmationModal
        isOpen={confirmation.isOpen}
        onClose={confirmation.handleClose}
        onConfirm={confirmation.handleConfirm}
        title={confirmation.options.title}
        message={confirmation.options.message}
        confirmText={confirmation.options.confirmText}
        cancelText={confirmation.options.cancelText}
        type={confirmation.options.type}
        loading={confirmation.loading}
      />
    </DashboardLayout>
  );
}

export default function CreditCardPurchasesPage() {
  return (
    <PageGuard requiredRole="USER" requiredPermission="FINANCIAL_ACCOUNTS">
      <CreditCardPurchasesPageInner />
    </PageGuard>
  );
}
