"""가상 데이터로 시험용 엑셀 파일을 만든다. 모든 이름과 번호는 가짜다.
사용법: python3 scripts/make-fixtures.py   (openpyxl 필요)"""
import datetime as dt, random, pathlib
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.table import Table, TableStyleInfo

out = pathlib.Path(__file__).parent.parent / 'tests/fixtures'
random.seed(7)
names = ['가나다', '홍길동', '김가상', '이시험', '박예시', '최견본', '정샘플', '강모의', '조연습', '윤테스트', '장가짜', '임임시']

def head(ws, row, titles):
    for c, t in enumerate(titles, 1):
        cell = ws.cell(row, c, t)
        cell.font = Font(name='맑은 고딕', bold=True); cell.fill = PatternFill('solid', fgColor='DDEBF7'); cell.alignment = Alignment(horizontal='center')

def patients(path, n):
    wb = Workbook(); ws = wb.active; ws.title = '환자명단'
    ws['A1'] = '2026년 12월 입원 환자 명단 (가상)'; ws.merge_cells('A1:H1'); ws['A1'].font = Font(size=14, bold=True)
    head(ws, 3, ['등록번호', '성명', '성별', '진료과', '입원일', '퇴원일', '연락처', '본인부담금'])
    for i in range(n):
        r = 4 + i
        d = dt.datetime(2026, 11, 1) + dt.timedelta(days=random.randint(0, 50))
        e = d + dt.timedelta(days=random.randint(1, 14))
        tail = f'{random.randint(0, 9999):04d}'
        ws.cell(r, 1, f'{1000 + i * 7:08d}'); ws.cell(r, 2, names[i % 12]); ws.cell(r, 3, random.choice('남여'))
        ws.cell(r, 4, random.choice(['내과', '외과', '정형외과', '소아과']))
        ws.cell(r, 5, [d, d.strftime('%Y.%m.%d'), d.strftime('%Y%m%d'), d.strftime('%y.%m.%d')][i % 4])
        c = ws.cell(r, 6, e if i % 9 else None); c.number_format = 'yyyy-mm-dd'
        if i % 4 == 0: ws.cell(r, 5).number_format = 'yyyy-mm-dd'
        ws.cell(r, 7, [f'010-0000-{tail}', f'0100000{tail}', f'010 0000 {tail}', '없음'][i % 4 if i % 15 else 3])
        ws.cell(r, 8, random.randint(1, 90) * 10000).number_format = '#,##0'
    for c in range(1, 9):  # 중복 2행
        for src, dst in ((4, 4 + n), (6, 5 + n)):
            a = ws.cell(src, c); b = ws.cell(dst, c, a.value); b.number_format = a.number_format
    ws.column_dimensions['B'].width = 14; ws.column_dimensions['G'].width = 18
    wb.save(path)

patients(out / '환자명단.xlsx', 40)
patients(out / '큰파일.xlsx', 10000)

wb = Workbook(); ws = wb.active; ws.title = '재고'
head(ws, 1, ['품목명', '분류', '재고', '최소수량', '단가', '금액', '유통기한'])
items = [('거즈', '소모품'), ('주사기 5ml', '소모품'), (' 알코올솜', '소모품'), ('수액세트 ', '소모품'), ('체온계', '장비'), ('혈압계', '장비'), ('마스크', '보호구'), ('장갑  M', '보호구'), ('장갑  L', '보호구'), ('손소독제', '소모품')]
for i, (n, k) in enumerate(items, 2):
    q, m, p = random.randint(0, 80), random.choice([10, 20, 30]), random.randint(1, 40) * 500
    for c, v in enumerate([n, k, q, m, p, f'=C{i}*E{i}', dt.datetime(2027, 1 + i % 12, 15)], 1): ws.cell(i, c, v)
    ws.cell(i, 7).number_format = 'yyyy-mm-dd'
ws['A12'] = '합계'; ws['C12'] = '=SUM(C2:C11)'; ws['F12'] = '=SUM(F2:F11)'
ch = BarChart(); ch.add_data(Reference(ws, min_col=3, min_row=1, max_row=11), titles_from_data=True); ws.add_chart(ch, 'J2')
wb.save(out / '재고.xlsx')

wb = Workbook(); ws = wb.active; ws.title = '근무표'
head(ws, 1, ['날짜', '이름', '근무', '병동', '근무시간'])
for i in range(30):
    ws.append([dt.datetime(2026, 12, 1 + i // 3), names[i % 5], ['D', 'E', 'N'][i % 3], ['3병동', '5병동'][i % 2], [8, 8, 10][i % 3]]); ws.cell(i + 2, 1).number_format = 'yyyy-mm-dd'
wb.save(out / '근무표.xlsx')

wb = Workbook(); ws = wb.active; ws.title = '표'
ws.append(['병동', '이름', '점수']); [ws.append(r) for r in [['3병동', '가', 3], [None, '나', 1], ['5병동', '다', 2]]]
ws.merge_cells('A2:A3'); ws['B2'].comment = Comment('가의 메모', '시험')
t2 = wb.create_sheet('표기능'); [t2.append(r) for r in [['이름', '값'], ['b', 2], ['a', 1]]]
t = Table(displayName='T1', ref='A1:B3'); t.tableStyleInfo = TableStyleInfo(name='TableStyleMedium9', showRowStripes=True); t2.add_table(t)
wb.save(out / '복잡한파일.xlsx')

(out / '검사일정.csv').write_bytes('예약번호,이름,검사,예약일,비고\r\n0012,홍길동,X-ray,2026-12-30,"금식, 필요"\r\n0013,김가상,초음파,2026-12-29,\r\n0014,이시험,X-ray,2027-01-02,보호자 동반\r\n'.encode('cp949'))
