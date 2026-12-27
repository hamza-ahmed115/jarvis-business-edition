// The owner's answer to a screen task's question, classified in code. One classifier for the server
// (which decides) and the window (which uses it to ignore its own "Okay?" coming back): it lives in
// public/js/answer-words.js, a pure module with no browser APIs.
export { classifyAnswer, answerWords } from '../../public/js/answer-words.js';
