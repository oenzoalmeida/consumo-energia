# EnergyLab | Previsão diária de consumo

Experimento local separado da calculadora web. Compara, em kWh:

- **Persistência:** repete a última observação.
- **Média móvel:** usa a média das 3 observações anteriores.
- **Ingênuo sazonal:** repete a observação de 7 dias atrás.

A avaliação reserva os últimos dias da série e prevê **um dia por vez**. Em cada previsão só entram observações de dias anteriores, inclusive as do período de avaliação que já teriam sido medidas. As janelas são declaradas antes da avaliação, sem ajuste sobre os resultados. MAE é o erro absoluto médio; RMSE penaliza mais os erros grandes. Menor é melhor. Isso não é previsão de vários dias de uma só vez.

## Como rodar

Python 3.10+, sem pacotes externos, a partir da raiz do repositório:

```bash
python -m analytics analytics/data/weekly.csv --holdout 14
python -m analytics analytics/data/trend.csv --holdout 14
python -m unittest discover -s analytics
```

O CSV tem cabeçalho `date,kwh`, uma linha por dia com data no formato `YYYY-MM-DD`, consumo em kWh com ponto decimal e dias consecutivos em ordem crescente. O comando rejeita lacunas, duplicidades e consumos inválidos. A saída JSON traz datas, tamanho das janelas e erros de cada método.

## Resultados reproduzíveis

Cada arquivo contém 28 dias sintéticos: 14 de histórico inicial e 14 de avaliação. O cenário semanal repete um perfil de sete dias com variação determinística; o cenário crescente aumenta 0,5 kWh ao dia.

| Cenário | Persistência MAE / RMSE | Média móvel MAE / RMSE | Sazonal MAE / RMSE |
|---|---:|---:|---:|
| Padrão semanal | 2,64 / 3,30 | 2,86 / 3,33 | **0,49 / 0,50** |
| Tendência crescente | **0,50 / 0,50** | 1,00 / 1,00 | 3,50 / 3,50 |

Nenhum método venceu nos dois cenários. As séries demonstram o protocolo; não medem precisão em consumo real nem economia na conta. A aplicação salva cenários de simulação, não uma série de medição diária usada neste experimento. Para avaliar uso real, será necessário um conjunto de medições apropriado, documentado e autorizado, com período e parâmetros definidos antes da avaliação.

Uma [avaliação exploratória com medições públicas](UCI-235.md) complementa os cenários sintéticos. Os resultados e as limitações de cobertura estão separados.

O código de persistência e a comparação com média móvel aproveitam o esboço de `feat/energy-analytics-lab`. Esta versão foi portada para a main de referência sem integrar os outros commits da branch histórica. Não conecta ao banco, não chama a API e não altera produção.
