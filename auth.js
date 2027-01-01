import { getDocs, addDoc, doc, getDoc, query, where } from "https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js";
import { groupsCollection } from "./config.js";
import { state } from "./state.js";
import { hashPassword, openModalWithHistory, closeModalWithHistory, copyToClipboard, setButtonBusy } from "./utils.js";
import { loadPosts, resetBoardView } from "./board.js";
import { loadSongs } from "./songs.js";

const SHARE_BASE_URL = 'https://csy870617.github.io/ChurchChoir/';
const STORAGE_KEY = 'choir_room_credentials';

// 다음 방문 때 자동으로 다시 입장할 수 있도록 저장 (비밀번호는 해시만 저장)
function saveCredentials(church, choir, pwHash) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ church, choir, pw: pwHash }));
    } catch (e) {}
}

function loadCredentials() {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
}

function clearCredentials() {
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
}

// 입력창 자동 채우기용 저장값. [나가기]를 해도 지우지 않아,
// 다음에 입장할 때 교회 이름·성가대 이름·비밀번호를 다시 입력하지 않아도 된다.
const PREFILL_KEY = 'choir_room_prefill';

function savePrefill(church, choir, pw) {
    try {
        localStorage.setItem(PREFILL_KEY, JSON.stringify({ church, choir, pw }));
    } catch (e) {}
}

function loadPrefill() {
    try {
        const raw = localStorage.getItem(PREFILL_KEY);
        return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
}

export function openRoomModal() {
    const prefill = loadPrefill();
    document.getElementById('room-church').value = (prefill && prefill.church) || '';
    document.getElementById('room-choir').value = (prefill && prefill.choir) || '';
    document.getElementById('room-pw').value = (prefill && prefill.pw) || '';
    openModalWithHistory('room-modal');
}

export function closeRoomModal() { closeModalWithHistory(); }

function readRoomInputs() {
    return {
        church: document.getElementById('room-church').value.trim(),
        choir: document.getElementById('room-choir').value.trim(),
        pw: document.getElementById('room-pw').value.trim()
    };
}

function buildRoomQuery(hashedPw, church, choir) {
    return query(
        groupsCollection,
        where("churchName", "==", church),
        where("choirName", "==", choir),
        where("password", "==", hashedPw)
    );
}

function applyRoomLogin(roomDoc) {
    const roomData = roomDoc.data();
    state.currentGroupId = roomDoc.id;
    state.currentChurchName = roomData.churchName;
    state.currentChoirName = roomData.choirName;
    state.currentLoginPw = roomData.password;

    document.getElementById('room-title-church').textContent = roomData.churchName;
    document.getElementById('room-title-choir').textContent = roomData.choirName;
    document.getElementById('btn-open-room').style.display = 'none';
    document.getElementById('room-section').style.display = 'block';

    saveCredentials(roomData.churchName, roomData.choirName, roomData.password);

    loadPosts();
    loadSongs();
}

// 생성 처리 중 버튼을 다시 눌러도 연습실이 중복 생성되지 않도록 재진입 차단
let isCreatingRoom = false;

export async function createRoom() {
    if (isCreatingRoom) return;

    const { church, choir, pw } = readRoomInputs();
    if (!church || !choir || !pw) { alert("교회 이름, 성가대 이름, 비밀번호를 모두 입력해주세요."); return; }

    isCreatingRoom = true;
    setButtonBusy('#room-modal .btn-outline', true);
    try {
        const hashedPw = await hashPassword(pw);
        const snap = await getDocs(buildRoomQuery(hashedPw, church, choir));
        if (!snap.empty) {
            alert("이미 존재하는 연습실입니다. [입장하기]를 눌러주세요.");
            return;
        }

        const roomData = {
            churchName: church,
            choirName: choir,
            password: hashedPw,
            createdAt: new Date().toISOString()
        };
        const docRef = await addDoc(groupsCollection, roomData);

        savePrefill(church, choir, pw);
        applyRoomLogin({ id: docRef.id, data: () => roomData });
        closeRoomModal();
    } catch (e) {
        console.error(e);
        alert("연습실 생성 중 오류가 발생했습니다.");
    } finally {
        isCreatingRoom = false;
        setButtonBusy('#room-modal .btn-outline', false);
    }
}

// 입장 처리 중 버튼을 다시 눌러도 입장·목록 불러오기가 겹치지 않도록 재진입 차단
let isLoggingIn = false;

export async function loginRoom() {
    if (isLoggingIn) return;

    const { church, choir, pw } = readRoomInputs();
    if (!church || !choir || !pw) { alert("교회 이름, 성가대 이름, 비밀번호를 모두 입력해주세요."); return; }

    isLoggingIn = true;
    setButtonBusy('#room-modal .btn-save', true);
    try {
        const hashedPw = await hashPassword(pw);
        const snap = await getDocs(buildRoomQuery(hashedPw, church, choir));
        if (snap.empty) {
            alert("일치하는 연습실이 없습니다.\n정보를 다시 확인하거나 [만들기]로 새로 만들어주세요.");
            return;
        }

        savePrefill(church, choir, pw);
        applyRoomLogin(snap.docs[0]);
        closeRoomModal();
    } catch (e) {
        console.error(e);
        alert("입장 중 오류가 발생했습니다.");
    } finally {
        isLoggingIn = false;
        setButtonBusy('#room-modal .btn-save', false);
    }
}

// 초대 링크(?room=<연습실 id>)로 접속했을 때 자동 입장.
// 반환값은 URL에 초대 파라미터가 있었는지 여부 (있었다면 저장된 정보로 재시도할 필요 없음)
export async function tryAutoLoginFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const roomId = params.get('room');
    if (!roomId) return false;

    try {
        const docSnap = await getDoc(doc(groupsCollection, roomId));
        // 확인이 끝나면 주소창에서 제거 (통신 오류일 때는 새로고침으로 다시 시도할 수 있게 남겨둠)
        history.replaceState({}, document.title, window.location.pathname);
        if (!docSnap.exists()) {
            alert("초대 링크가 유효하지 않습니다. 성가대 대표에게 새 초대 링크를 요청해주세요.");
            return true;
        }
        applyRoomLogin(docSnap);
    } catch (e) {
        console.error(e);
        alert("연습실에 입장하지 못했습니다. 네트워크 상태를 확인한 뒤 새로고침해주세요.");
    }
    return true;
}

// 이전 방문 때 입장했던 연습실 정보가 저장돼 있으면 다시 물어보지 않고 자동 입장
export async function tryAutoLoginFromStorage() {
    const creds = loadCredentials();
    if (!creds || !creds.church || !creds.choir || !creds.pw) return;

    try {
        const snap = await getDocs(buildRoomQuery(creds.pw, creds.church, creds.choir));
        if (snap.empty) {
            clearCredentials(); // 방이 삭제되었거나 정보가 바뀐 경우 저장된 정보를 정리
            return;
        }
        applyRoomLogin(snap.docs[0]);
    } catch (e) {
        console.error(e);
    }
}

export async function inviteMembers() {
    if (!state.currentGroupId || !state.currentChurchName || !state.currentChoirName) {
        alert("연습실에 입장한 후 이용해주세요.");
        return;
    }

    const shareUrl = `${SHARE_BASE_URL}?room=${state.currentGroupId}`;
    const title = `[${state.currentChurchName} ${state.currentChoirName}]`;
    const text = '링크를 누르면 자동으로 연습실에 입장돼요.';

    if (navigator.share) {
        try {
            await navigator.share({ title, text, url: shareUrl });
        } catch (err) {
            if (err.name !== 'AbortError') console.error('공유 실패:', err);
        }
    } else {
        copyToClipboard(shareUrl);
    }
}

export function logoutRoom() {
    state.currentGroupId = null;
    state.currentChurchName = null;
    state.currentChoirName = null;
    state.currentLoginPw = null;
    state.currentSongId = null;

    clearCredentials();
    resetBoardView(); // 글쓰기 화면이 열린 채로 나가도 다음 입장 때는 목록 화면으로 시작

    document.getElementById('room-section').style.display = 'none';
    document.getElementById('btn-open-room').style.display = ''; // CSS 기본값(flex, 가로 꽉 채움)으로 복원
}
