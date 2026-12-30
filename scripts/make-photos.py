"""가짜 문서를 휴대전화로 찍은 것 같은 사진을 만든다. 사용법: python3 scripts/make-photos.py   (Pillow, macOS 글꼴 필요)
정답은 eval/images/answers.json에 함께 쓴다."""
import json, pathlib, random
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageEnhance
out = pathlib.Path(__file__).parent.parent / 'eval/images'
random.seed(11)
font = lambda s: ImageFont.truetype('/System/Library/Fonts/AppleSDGothicNeo.ttc', s)
names = ['가나다', '홍길동', '김가상', '이시험', '박예시', '최견본', '정샘플', '강모의', '조연습', '윤테스트', '장가짜', '임임시']

def table(title, rows, widths, size=30, height=58):
    img = Image.new('RGB', (sum(widths) + 160, height * len(rows) + 220), 'white'); d = ImageDraw.Draw(img)
    d.text((80, 60), title, font=font(size + 14), fill='#111')
    y = 150
    for r, row in enumerate(rows):
        x = 80
        for w, cell in zip(widths, row):
            d.rectangle((x, y, x + w, y + height), outline='#444', width=2, fill='#e8e8e8' if r == 0 else None)
            d.text((x + 14, y + (height - size) / 2 - 4), cell, font=font(size), fill='#111'); x += w
        y += height
    return img
def letter(lines, size=32):
    img = Image.new('RGB', (1240, 120 + int(size * 1.9) * len(lines)), 'white'); d = ImageDraw.Draw(img)
    for i, line in enumerate(lines): d.text((80, 60 + i * int(size * 1.9)), line, font=font(size), fill='#111')
    return img
def photo(img, angle, blur, shade):
    big = Image.new('RGB', (img.width + 160, img.height + 160), '#8a7a66'); big.paste(img, (80, 80))
    big = big.rotate(angle, expand=True, fillcolor='#8a7a66', resample=Image.BICUBIC)
    dark = Image.linear_gradient('L').resize(big.size).rotate(90 if shade > 0 else 0)
    big = Image.composite(big, ImageEnhance.Brightness(big).enhance(1 - abs(shade)), dark)
    noise = Image.effect_noise(big.size, 18).convert('RGB')
    big = Image.blend(big, noise, 0.08).filter(ImageFilter.GaussianBlur(blur))
    big.thumbnail((1600, 1600)); return big

answers = {}
patients = [['등록번호', '성명', '진료과', '입원일', '연락처']] + [[f'{random.randint(1000, 99999):08d}', n, random.choice(['내과', '외과', '정형외과']), f'2026-12-{random.randint(1, 28):02d}', f'010-0000-{random.randint(0, 9999):04d}'] for n in names]
stock = [['품목', '규격', '수량', '단가', '유통기한']] + [[a, b, str(random.randint(3, 480)), f'{random.randint(10, 999) * 50:,}', f'2027.{random.randint(1, 12):02d}.{random.randint(1, 28):02d}'] for a, b in [('거즈', '5×5cm'), ('주사기', '5ml'), ('장갑', 'M'), ('장갑', 'L'), ('반창고', '2.5cm'), ('소독솜', '100매'), ('마스크', '대형'), ('체온계', '전자식')]]
notice = ['가상의원 공지 제2026-31호', '제목: 하반기 감염관리 교육 안내', '1. 일시: 2026년 12월 18일(금) 오후 2시 30분', '2. 장소: 본관 3층 회의실', '3. 대상: 간호부, 원무과 전 직원 47명', '4. 신청: 12월 15일까지 내선 214번', '5. 참석하지 못하면 12월 22일 오전 10시', '   보충 교육에 참석해 주시기 바랍니다.', '문의: 간호부 김가상 (02-0000-1857)']
for name, img, answer in [
    ('명단-스캔', table('입원 환자 명단 (가상)', patients, [220, 170, 190, 230, 290]), {'rows': patients}),
    ('명단-사진', photo(table('입원 환자 명단 (가상)', patients, [220, 170, 190, 230, 290]), 2.5, 0.8, 0.45), {'rows': patients}),
    ('재고-사진', photo(table('물품 재고표 (가상)', stock, [200, 190, 140, 190, 230]), -3, 1.0, -0.5), {'rows': stock}),
    ('공지-사진', photo(letter(notice), 2, 0.9, 0.4), {'lines': [n.strip() for n in notice]})]:
    img.thumbnail((1600, 1600)); img.save(out / f'{name}.jpg', quality=82); answers[name] = answer
(out / 'answers.json').write_text(json.dumps(answers, ensure_ascii=False, indent=1))
